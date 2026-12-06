/* --------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 * ------------------------------------------------------------------------------------------ */

import * as path from 'path';
//import { tmpdir } from 'node:os';
import { workspace, ExtensionContext } from 'vscode';

import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind
} from 'vscode-languageclient/node';
import {
  convertToWindows1252,
  UnrepresentableCharacterPolicy
} from './windows1252';
import { createMarkdownExtension } from './markdown';

import * as vscode from 'vscode';
//import context from 'vscode';

let client: LanguageClient;
let encodingPromptQueue = Promise.resolve();
const handledEncodingPrompts = new Set<string>();

interface Utf8FileDetectedParams {
  uri: string;
}

interface EncodingConvertedParams {
  uri: string;
}

interface SemanticViewportParams {
  uri: string;
  version: number;
  position: { line: number; character: number };
  visibleRanges: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  }[];
}

const pendingSemanticViewports = new Map<string, SemanticViewportParams>();
let semanticViewportTimer: ReturnType<typeof setTimeout> | undefined;

function queueSemanticViewport(editor: vscode.TextEditor): void {
  if (
    editor.document.languageId !== 'plain' ||
    editor.document.uri.scheme !== 'file'
  ) {
    return;
  }
  const uri = editor.document.uri.toString();
  pendingSemanticViewports.set(uri, {
    uri,
    version: editor.document.version,
    position: {
      line: editor.selection.active.line,
      character: editor.selection.active.character
    },
    visibleRanges: editor.visibleRanges.map(range => ({
      start: {
        line: range.start.line,
        character: range.start.character
      },
      end: {
        line: range.end.line,
        character: range.end.character
      }
    }))
  });
  if (semanticViewportTimer) {
    return;
  }
  semanticViewportTimer = setTimeout(() => {
    semanticViewportTimer = undefined;
    const updates = [...pendingSemanticViewports.values()];
    pendingSemanticViewports.clear();
    for (const update of updates) {
      void client.sendNotification(
        'plain/semanticViewport',
        update
      ).catch(error => console.error(
        `Could not notify semantic viewport for ${update.uri}: ${
          error instanceof Error ? error.message : String(error)
        }`
      ));
    }
  }, 80);
}

async function convertUtf8File(uriString: string): Promise<boolean> {
  const uri = vscode.Uri.parse(uriString);
  const openDocument = workspace.textDocuments.find(
    document => document.uri.toString() === uriString
  );
  const fileBytes = await workspace.fs.readFile(uri);
  let diskSource: string;
  try {
    diskSource = new TextDecoder('utf-8', { fatal: true }).decode(fileBytes);
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
    await vscode.window.showInformationMessage(
      `"${path.basename(uri.fsPath)}" is not encoded in UTF-8.`
    );
    return false;
  }

  const source = openDocument?.isDirty
    ? openDocument.getText()
    : diskSource;
  const probe = convertToWindows1252(source, 'replace');
  let policy: UnrepresentableCharacterPolicy = 'replace';
  if (probe.unrepresentableCount > 0) {
    const removeAction = 'Remove incompatible characters';
    const replaceAction = 'Replace with ?';
    const keepAction = 'Keep UTF-8';
    const choice = await vscode.window.showWarningMessage(
      `"${path.basename(uri.fsPath)}" contains ${probe.unrepresentableCount} character(s) that cannot be represented in Windows-1252.`,
      { modal: true },
      removeAction,
      replaceAction,
      keepAction
    );
    if (choice === removeAction) {
      policy = 'remove';
    } else if (choice !== replaceAction) {
      return false;
    }
  } else {
    const convertAction = 'Convert to Windows-1252';
    const keepAction = 'Keep UTF-8';
    const choice = await vscode.window.showWarningMessage(
      `"${path.basename(uri.fsPath)}" is in UTF-8, but the compiler accepts Windows-1252. Do you want to convert the file?`,
      { modal: true },
      convertAction,
      keepAction
    );
    if (choice !== convertAction) {
      return false;
    }
  }

  const conversion = convertToWindows1252(source, policy);
  if (openDocument) {
    const currentText = openDocument.getText();
    if (currentText !== conversion.text) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        uri,
        new vscode.Range(
          new vscode.Position(0, 0),
          openDocument.positionAt(currentText.length)
        ),
        conversion.text
      );
      if (!await workspace.applyEdit(edit)) {
        throw new Error(`Could not update the document "${uri.fsPath}".`);
      }
    }
    if (openDocument.isDirty && !await openDocument.save()) {
      throw new Error(`Could not save the document "${uri.fsPath}".`);
    }
  }

  await workspace.fs.writeFile(uri, conversion.bytes);
  const lossSummary = conversion.unrepresentableCount > 0
    ? ` ${conversion.unrepresentableCount} incompatible character(s) were ${
      policy === 'remove' ? 'removed' : 'replaced by ?'
    }.`
    : '';
  await vscode.window.showInformationMessage(
    `"${path.basename(uri.fsPath)}" was converted to Windows-1252.${lossSummary}`
  );
  return true;
}

export async function activate(context: ExtensionContext) {
  // The server is implemented in node
  const serverModule = context.asAbsolutePath(
    path.join('server', 'out', 'server.js')
  );/*
  const cpuProfileOptions = process.env.plain_LSP_CPU_PROFILE === '1'
    ? { execArgv: ['--cpu-prof', `--cpu-prof-dir=${tmpdir()}`] }
    : undefined;
*/
  // If the extension is launched in debug mode then the debug server options are used
  // Otherwise the run options are used
  const serverOptions: ServerOptions = {
    run: {
      module: serverModule,
      transport: TransportKind.ipc
      /*,
      ...(cpuProfileOptions ? { options: cpuProfileOptions } : {})*/
    },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc
      /*,
      ...(cpuProfileOptions ? { options: cpuProfileOptions } : {})*/
    }
  };

  // Options to control the language client
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: 'file', language: 'plain' }],
    synchronize: {
      fileEvents: workspace.createFileSystemWatcher('**/*.plain')
    }
  };

  // Create the language client and start the client.
  client = new LanguageClient(
    'plainEnglishLanguageServer',
    'Plain English Language Server',
    serverOptions,
    clientOptions
  );

  context.subscriptions.push(
    client.onNotification(
      'plain/utf8FileDetected',
      (params: Utf8FileDetectedParams) => {
        if (handledEncodingPrompts.has(params.uri)) {
          return;
        }
        handledEncodingPrompts.add(params.uri);
        encodingPromptQueue = encodingPromptQueue
          .then(async () => {
            const converted = await convertUtf8File(params.uri);
            if (converted) {
              await client.sendNotification(
                'plain/encodingConverted',
                { uri: params.uri } satisfies EncodingConvertedParams
              );
            }
          })
          .catch(error => {
            handledEncodingPrompts.delete(params.uri);
            void vscode.window.showErrorMessage(
              `Failed to convert "${path.basename(vscode.Uri.parse(params.uri).fsPath)}": ${
                error instanceof Error ? error.message : String(error)
              }`
            );
          });
      }
    )
  );
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection(event =>
      queueSemanticViewport(event.textEditor)
    ),
    vscode.window.onDidChangeTextEditorVisibleRanges(event =>
      queueSemanticViewport(event.textEditor)
    )
  );

  // Start the client. This will also launch the server
  client.start();
  context.subscriptions.push(stopProfileCommand);
  return createMarkdownExtension(context.extensionPath);
}

const stopProfileCommand = vscode.commands.registerCommand(
    'plain.stopCpuProfile',
    async () => {
        if (!client) {
            return;
        }

        await client.sendRequest('plain/profile/stop');

        vscode.window.showInformationMessage(
            'CPU profiling stopped. Check the language server output for the file.'
        );
    }
);


export function deactivate(): Thenable<void> | undefined {
  if (semanticViewportTimer) {
    clearTimeout(semanticViewportTimer);
    semanticViewportTimer = undefined;
  }
  pendingSemanticViewports.clear();
  if (!client) {
    return undefined;
  }
  return client.stop();
}
