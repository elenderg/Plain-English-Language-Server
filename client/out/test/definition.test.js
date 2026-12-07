"use strict";
/* --------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 * ------------------------------------------------------------------------------------------ */
Object.defineProperty(exports, "__esModule", { value: true });
const vscode = require("vscode");
const assert = require("assert");
const promises_1 = require("node:fs/promises");
const helper_1 = require("./helper");
function typeName(value) {
    let suffix = '';
    do {
        suffix = String.fromCharCode(97 + value % 26) + suffix;
        value = Math.floor(value / 26) - 1;
    } while (value >= 0);
    return `type${suffix}`;
}
suite('Plain English definitions', () => {
    const docUri = (0, helper_1.getDocUri)('definitions/definition.plain');
    // Symbols, navigation, and workspace references.
    test('Provides document symbols for an open source document', async () => {
        await (0, helper_1.activate)(docUri);
        const missingType = `missingType${Date.now()}`;
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri, diagnostics => diagnostics.some(diagnostic => diagnostic.message === `Unknown base type "${missingType}".`));
        await (0, helper_1.setTestContent)([
            'An type is an byte.',
            `An missing type is an ${missingType}.`
        ].join('\n'));
        await diagnosticsUpdated;
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        assert.ok(symbols?.some(symbol => symbol.name === 'type'));
    });
    test('Completes declared symbols and locates routine implementations', async () => {
        await (0, helper_1.activate)(docUri);
        const source = [
            'An box is an record with an byte called age.',
            'The window is an box.',
            'An testCompletion is an missingCompletionType.',
            'To center an box:',
            '  Exit.',
            'To test:',
            '  Put 0 into an byte called total.',
            '  Center the window.',
            '  '
        ].join('\n');
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri, diagnostics => diagnostics.some(diagnostic => diagnostic.message ===
            'Unknown base type "missingCompletionType".'));
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const completionResult = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', docUri, document.positionAt(document.getText().length));
        const completions = Array.isArray(completionResult)
            ? completionResult
            : completionResult?.items ?? [];
        const labels = new Set(completions.map(item => item.label));
        assert.ok(labels.has('box'));
        assert.ok(labels.has('age'));
        assert.ok(labels.has('window'));
        assert.ok(labels.has('center'));
        assert.ok(labels.has('total'));
        const implementationResults = await vscode.commands.executeCommand('vscode.executeImplementationProvider', docUri, document.positionAt(document.getText().indexOf('Center') + 1));
        assert.equal(implementationResults?.length, 1);
        assert.equal(implementationResults[0].uri.toString(), docUri.toString());
        assert.match(document.getText(implementationResults[0].range), /Exit\./u);
        const routineHover = await vscode.commands.executeCommand('vscode.executeHoverProvider', docUri, document.positionAt(document.getText().indexOf('center') + 1));
        const routineHoverText = routineHover?.[0]?.contents.map(content => typeof content === 'string' ? content : content.value).join('\n') ?? '';
        assert.match(routineHoverText, /To center/u);
        assert.match(routineHoverText, /Parameters: an\(the\) box/u);
        const localHover = await vscode.commands.executeCommand('vscode.executeHoverProvider', docUri, document.positionAt(document.getText().indexOf('total') + 1));
        const localHoverText = localHover?.[0]?.contents.map(content => typeof content === 'string' ? content : content.value).join('\n') ?? '';
        assert.match(localHoverText, /Local variable/u);
        assert.match(localHoverText, /Type: `byte`/u);
    });
    test('Resolves declarations and diagnostics from sibling source files', async () => {
        await (0, helper_1.activate)(docUri);
        const externalPath = (0, helper_1.getDocPath)('definitions/cross-file-types.plain');
        const externalUri = vscode.Uri.file(externalPath);
        await (0, promises_1.writeFile)(externalPath, [
            'An character is an byte.',
            'The external symbol is an character.',
            'To count an character:',
            '  Exit.'
        ].join('\n'), 'latin1');
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri, diagnostics => diagnostics.some(diagnostic => diagnostic.message === 'Routine "verify sync" has in the statements.'));
        try {
            await (0, helper_1.setTestContent)([
                'An letter is an character.',
                'The local symbol is an character.',
                'To test:',
                '  Count an character.',
                '  Put 1 into the external symbol.',
                'To verify sync:'
            ].join('\n'));
            await diagnosticsUpdated;
            const document = await vscode.workspace.openTextDocument(docUri);
            const text = document.getText();
            const diagnostics = vscode.languages.getDiagnostics(docUri);
            assert.deepEqual(diagnostics.filter(diagnostic => /Unknown (base type|global variable type|variable)|No compatible routine found/u
                .test(diagnostic.message)), []);
            const typeOffset = text.indexOf('character');
            const typeDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(typeOffset + 2));
            assert.ok(typeDefinitions);
            assert.equal(typeDefinitions[0].uri.toString(), externalUri.toString());
            const typeDefinition = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(text.indexOf('local symbol') + 2));
            assert.ok(typeDefinition);
            assert.equal(typeDefinition[0].uri.toString(), externalUri.toString());
            const routineOffset = text.indexOf('Count') + 1;
            const routineDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(routineOffset));
            assert.ok(routineDefinitions);
            assert.equal(routineDefinitions[0].uri.toString(), externalUri.toString());
            const routineImplementations = await vscode.commands.executeCommand('vscode.executeImplementationProvider', docUri, document.positionAt(routineOffset));
            assert.equal(routineImplementations?.length, 1);
            assert.equal(routineImplementations[0].uri.toString(), externalUri.toString());
            const variableOffset = text.lastIndexOf('external symbol') + 3;
            const variableDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(variableOffset));
            assert.ok(variableDefinitions);
            assert.equal(variableDefinitions[0].uri.toString(), externalUri.toString());
            const variableHover = await vscode.commands.executeCommand('vscode.executeHoverProvider', docUri, document.positionAt(variableOffset));
            const variableHoverText = variableHover?.[0]?.contents.map(content => typeof content === 'string' ? content : content.value).join('\n') ?? '';
            assert.match(variableHoverText, /\*\*external symbol\*\*/u);
            assert.match(variableHoverText, /Global variable/u);
            assert.match(variableHoverText, /Type: `character`/u);
        }
        finally {
            await (0, promises_1.unlink)(externalPath);
        }
    });
    test('Diagnoses duplicate type declarations across sibling source files', async () => {
        await (0, helper_1.activate)(docUri);
        const typeName = `duplicatedType${Date.now()}`;
        const externalPath = (0, helper_1.getDocPath)('definitions/duplicate-type-test.plain');
        const externalUri = vscode.Uri.file(externalPath);
        await (0, promises_1.writeFile)(externalPath, `An ${typeName} is an byte.`, 'latin1');
        let externalDocument;
        try {
            externalDocument = await vscode.workspace.openTextDocument(externalUri);
            const isDuplicateDiagnostic = (diagnostics) => diagnostics.some(diagnostic => diagnostic.message ===
                `Identifier "${typeName}" (type) already declared in this directory.`);
            const duplicateDiagnosticUpdated = new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                    listener.dispose();
                    reject(new Error('Timed out waiting for the duplicate declaration diagnostic.'));
                }, 15000);
                const listener = vscode.languages.onDidChangeDiagnostics(event => {
                    const hasDuplicate = event.uris.some(uri => isDuplicateDiagnostic(vscode.languages.getDiagnostics(uri)));
                    if (hasDuplicate) {
                        clearTimeout(timeout);
                        listener.dispose();
                        resolve();
                    }
                });
            });
            await (0, helper_1.setTestContent)(`An ${typeName} is an byte.`);
            await duplicateDiagnosticUpdated;
            const diagnostics = [
                ...vscode.languages.getDiagnostics(docUri),
                ...vscode.languages.getDiagnostics(externalUri)
            ].filter(diagnostic => diagnostic.message ===
                `Identifier "${typeName}" (type) already declared in this directory.`);
            assert.equal(diagnostics.length, 1);
            assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Error);
        }
        finally {
            if (externalDocument) {
                await vscode.window.showTextDocument(externalDocument);
                await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
            }
            await (0, promises_1.unlink)(externalPath);
        }
    });
    test('Keeps invalid-call diagnostics consistent when routine headers have indentation', async () => {
        await (0, helper_1.activate)(docUri);
        const unindentedPath = (0, helper_1.getDocPath)('definitions/routine-unindented.plain');
        const indentedPath = (0, helper_1.getDocPath)('definitions/routine-indented.plain');
        const unindentedUri = vscode.Uri.file(unindentedPath);
        const indentedUri = vscode.Uri.file(indentedPath);
        const routine = 'To do something with an character: Foo.';
        await (0, promises_1.writeFile)(unindentedPath, `An character is an byte. ${routine}`, 'latin1');
        await (0, promises_1.writeFile)(indentedPath, `An character is an byte.       ${routine}`, 'latin1');
        try {
            const unindentedDiagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(unindentedUri);
            const unindentedDocument = await vscode.workspace.openTextDocument(unindentedUri);
            await vscode.window.showTextDocument(unindentedDocument);
            await unindentedDiagnosticsUpdated;
            const unindentedDiagnostics = vscode.languages.getDiagnostics(unindentedUri);
            const indentedDiagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(indentedUri);
            const indentedDocument = await vscode.workspace.openTextDocument(indentedUri);
            await vscode.window.showTextDocument(indentedDocument);
            await indentedDiagnosticsUpdated;
            const indentedDiagnostics = vscode.languages.getDiagnostics(indentedUri);
            const invalidCallMessages = (diagnostics) => diagnostics
                .map(diagnostic => diagnostic.message)
                .filter(message => message.startsWith('No compatible routine found for '));
            assert.deepEqual(invalidCallMessages(unindentedDiagnostics), [
                'No compatible routine found for "Foo".'
            ]);
            assert.deepEqual(invalidCallMessages(indentedDiagnostics), invalidCallMessages(unindentedDiagnostics));
        }
        finally {
            await (0, promises_1.unlink)(unindentedPath);
            await (0, promises_1.unlink)(indentedPath);
        }
    });
    test('Resolves the multi-word type name without confusing similar names', async () => {
        await (0, helper_1.activate)(docUri);
        const document = await vscode.workspace.openTextDocument(docUri);
        assert.equal(document.languageId, 'plain');
        assert.equal(vscode.workspace.getConfiguration('files', document).get('encoding'), 'windows1252');
        const source = [
            'An white car is an record.',
            'An car type is an white car.',
            'An blue car is an byte.',
            'An transport is an blue car.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        const referenceOffset = document.getText().indexOf('white', document.getText().indexOf('\n')) + 2;
        const position = document.positionAt(referenceOffset);
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, position);
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(0, 3), new vscode.Position(0, 15)));
    });
    test('Shows documentation for primitive byte and structure types on hover', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An person is an record with an byte called age.',
            'The user is an person.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const hoverAt = async (term) => {
            const offset = text.indexOf(term);
            return vscode.commands.executeCommand('vscode.executeHoverProvider', docUri, document.positionAt(offset + 1));
        };
        const hoverText = (hover) => hover?.contents.map(content => typeof content === 'string' ? content : content.value).join('\n') ?? '';
        const byteHover = (await hoverAt('byte'))?.[0];
        assert.ok(byteHover);
        assert.match(hoverText(byteHover), /Represents an unsigned 8-bit integer value/u);
        assert.match(hoverText(byteHover), /`0` to `255`/u);
        assert.match(hoverText(byteHover), /`1 byte`/u);
        const structureHover = (await hoverAt('record'))?.[0];
        assert.ok(structureHover);
        assert.match(hoverText(structureHover), /composite data type/u);
        assert.match(hoverText(structureHover), /Allows grouping different fields into the single data unit/u);
        const typeHover = (await hoverAt('person'))?.[0];
        assert.ok(typeHover);
        assert.match(hoverText(typeHover), /\*\*person\*\*/u);
        assert.match(hoverText(typeHover), /Base type: `record`/u);
        assert.match(hoverText(typeHover), /`byte` age/u);
        const fieldHover = (await hoverAt('age'))?.[0];
        assert.ok(fieldHover);
        assert.match(hoverText(fieldHover), /\*\*age\*\*/u);
        assert.match(hoverText(fieldHover), /Type: `byte`/u);
        const variableHover = (await hoverAt('user'))?.[0];
        assert.ok(variableHover);
        assert.match(hoverText(variableHover), /\*\*user\*\*/u);
        assert.match(hoverText(variableHover), /Global variable/u);
        assert.match(hoverText(variableHover), /Type: `person`/u);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Shows documentation for naming and memory instructions on hover', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An type is an record with',
            '  An byte called name,',
            '  An byte called description,',
            '  Some bytes called values,',
            '  Some records called records.',
            'An pointer is an record.',
            'An thing is an pointer to an thing record.',
            'An thing record is an record.',
            'Some things are an record.',
            'An picture is an thing.',
            'The picture is an picture.',
            'To use an byte called x:',
            '  Privatize the x.',
            '  Push the original x.',
            'To allocate:',
            '  Allocate memory for an pointer.',
            '  Allocate memory for the picture.',
            '  Allocate memory for some things.',
            '  Unassign the pointer.',
            '  Deallocate the picture.',
            '  Destroy the things.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const hoverAt = async (term, offset = 1) => {
            const start = text.indexOf(term);
            assert.notEqual(start, -1, `Expected source to contain "${term}"`);
            const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', docUri, document.positionAt(start + offset));
            return hovers?.[0]?.contents.map(content => typeof content === 'string' ? content : content.value).join('\n') ?? '';
        };
        for (const word of [
            'called'
        ]) {
            assert.match(await hoverAt(word), /nomeiam campos of estruturas/u);
        }
        for (const term of [
            'Allocate memory for an pointer',
            'Allocate memory for the picture',
            'Allocate memory for some things'
        ]) {
            const hover = await hoverAt(term);
            assert.match(hover, /aloca memória para an parâmetro/u);
            assert.match(hover, /`pointer`, `thing` ou `things`/u);
        }
        assert.match(await hoverAt('Unassign the pointer'), /free the previously allocated memory/u);
        assert.match(await hoverAt('Deallocate the picture'), /free the previously allocated memory/u);
        assert.match(await hoverAt('Destroy the things'), /free the previously allocated memory/u);
        assert.match(await hoverAt('original'), /gets the original value of the variable or parameter/u);
    });
    test('Resolves definitions of global variables in assignment targets', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'The global variable is an byte.',
            'To make something:',
            '  Put 1 into the global variable.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const usageOffset = text.lastIndexOf('global variable') + 4;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(usageOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(0, 2), new vscode.Position(0, 17)));
    });
    test.skip('Resolves local variable declarations and references in Go to Definition', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An counter is an byte.',
            'To test:',
            '  Foo an counter.',
            '  Put 0 into an counter called other counter.',
            '  Foo into the other counter.',
            'To foo an counter:',
            '  Exit.',
            'To foo into an counter:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const declarationOffset = text.indexOf('other counter');
        const usageOffset = text.lastIndexOf('other counter');
        const definitionAt = async (offset) => vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset + 2));
        const expectedRange = new vscode.Range(document.positionAt(declarationOffset), document.positionAt(declarationOffset + 'other counter'.length));
        for (const definitions of [
            await definitionAt(declarationOffset),
            await definitionAt(usageOffset)
        ]) {
            assert.ok(definitions);
            assert.equal(definitions.length, 1);
            assert.deepEqual(definitions[0].range, expectedRange);
        }
        const typeDefinitionAt = async (offset) => vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(offset + 2));
        for (const typeDefinitions of [
            await typeDefinitionAt(declarationOffset),
            await typeDefinitionAt(usageOffset)
        ]) {
            assert.ok(typeDefinitions);
            assert.equal(typeDefinitions.length, 1);
            assert.deepEqual(typeDefinitions[0].range, new vscode.Range(new vscode.Position(0, 3), new vscode.Position(0, 11)));
        }
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves type definitions for global variables and structure fields', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const source = [
            'An string is an record.',
            'An number is an record.',
            '',
            'An person is an record with',
            '  An string called name,',
            '  An number called age,',
            '  An adress.',
            '',
            'An adress is an record with',
            '  An string called street name,',
            '  An number called house number.',
            '',
            'The client is an person.',
            '',
            'To use an person:',
            '  Exit.',
            '',
            'To run:',
            '  Use the client.',
            '  Put "João" into the client\'s name.',
            '  Put "Rua José da Silva" into the client\'s adress\'s street name.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const typeDefinitionAt = async (offset) => vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(offset));
        const globalDeclarationName = text.indexOf('client');
        const globalTypeDefinition = await typeDefinitionAt(globalDeclarationName + 2);
        assert.ok(globalTypeDefinition);
        assert.equal(globalTypeDefinition.length, 1);
        assert.deepEqual(globalTypeDefinition[0].range, new vscode.Range(new vscode.Position(3, 4), new vscode.Position(3, 10)));
        const globalReferenceName = text.lastIndexOf('client');
        const globalReferenceTypeDefinition = await typeDefinitionAt(globalReferenceName + 2);
        assert.ok(globalReferenceTypeDefinition);
        assert.equal(globalReferenceTypeDefinition.length, 1);
        assert.deepEqual(globalReferenceTypeDefinition[0].range, new vscode.Range(new vscode.Position(3, 4), new vscode.Position(3, 10)));
        const routineCallVariable = text.indexOf('client.', text.indexOf('Use'));
        const routineCallTypeDefinition = await typeDefinitionAt(routineCallVariable + 2);
        assert.ok(routineCallTypeDefinition);
        assert.equal(routineCallTypeDefinition.length, 1);
        assert.deepEqual(routineCallTypeDefinition[0].range, new vscode.Range(new vscode.Position(3, 4), new vscode.Position(3, 10)));
        const fieldName = text.lastIndexOf('street name');
        const fieldTypeDefinition = await typeDefinitionAt(fieldName + 2);
        assert.ok(fieldTypeDefinition);
        assert.equal(fieldTypeDefinition.length, 1);
        assert.deepEqual(fieldTypeDefinition[0].range, new vscode.Range(new vscode.Position(0, 4), new vscode.Position(0, 10)));
    });
    test('Resolves plural list element names to their singular type definition', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const source = [
            'An thing is an record.',
            'An coordinate is an record.',
            'An spot is an record.',
            '',
            'An vertex is an thing with',
            '  An coordinate called location X,',
            '  An coordinate called location Y,',
            '  An spot at the location X.',
            '',
            'An polygon is an thing with some vertices.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const pluralNameOffset = text.lastIndexOf('vertices');
        const definitions = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(pluralNameOffset + 2));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(4, 3), new vscode.Position(4, 10)));
    });
    test('Provides hierarchical document symbols for declarations and fields', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri, diagnostics => diagnostics.some(diagnostic => diagnostic.message === 'Unknown base type "null type".'));
        await (0, helper_1.setTestContent)([
            'An person is an record with',
            '  An number called age.',
            'The client is an person.',
            'To run with an person:',
            '  Exit.',
            'An non-existing type is an null type.'
        ].join('\n'));
        await diagnosticsUpdated;
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        assert.ok(symbols);
        assert.deepEqual(symbols.map(symbol => symbol.name), [
            'person',
            'client',
            'run with',
            'non-existing type'
        ]);
        assert.equal(symbols[0].kind, vscode.SymbolKind.Struct);
        assert.equal(symbols[0].children?.[0].name, 'age');
        assert.equal(symbols[1].kind, vscode.SymbolKind.Variable);
        assert.equal(symbols[2].kind, vscode.SymbolKind.Function);
        assert.equal(symbols[2].children?.[0].name, 'person');
    });
    test('Searches symbols in closed workspace source files', async () => {
        await (0, helper_1.activate)(docUri);
        const filePath = (0, helper_1.getDocPath)('definitions/workspace-symbol-test.plain');
        const fileUri = vscode.Uri.file(filePath);
        await (0, promises_1.writeFile)(filePath, 'An WorkspaceSymbolProbe is an record.\n', 'ascii');
        try {
            const symbols = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', 'WorkspaceSymbolProbe');
            const match = symbols?.find(symbol => symbol.name === 'WorkspaceSymbolProbe');
            assert.ok(match);
            assert.equal(match.location.uri.toString(), fileUri.toString());
        }
        finally {
            await (0, promises_1.unlink)(filePath);
        }
    });
    test('Finds type, routine, and global-variable references across the workspace', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const source = [
            'An car is an record.',
            'An sportive car is an car.',
            'An garage is an record with an car called vehicle.',
            'The current car is an car.',
            'The target car is an car.',
            'To drive an car:',
            '  Exit.',
            'To test:',
            '  Drive the current car.',
            '  Put the current car into the target car.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const externalPath = (0, helper_1.getDocPath)('definitions/references-test.plain');
        const externalUri = vscode.Uri.file(externalPath);
        await (0, promises_1.writeFile)(externalPath, 'An conversivel is an car.\n', 'latin1');
        try {
            const referencesAt = (offset) => vscode.commands.executeCommand('vscode.executeReferenceProvider', docUri, document.positionAt(offset), true);
            const typeOffset = text.indexOf('car') + 1;
            const typeReferences = await referencesAt(typeOffset);
            assert.ok(typeReferences);
            assert.ok(typeReferences.length >= 5);
            assert.ok(typeReferences.some(reference => reference.uri.toString() === externalUri.toString()));
            const routineOffset = text.indexOf('drive') + 2;
            const routineReferences = await referencesAt(routineOffset);
            assert.ok(routineReferences);
            assert.equal(routineReferences.length, 2);
            const variableOffset = text.indexOf('current car') + 2;
            const variableReferences = await referencesAt(variableOffset);
            assert.ok(variableReferences);
            assert.equal(variableReferences.length, 3);
        }
        finally {
            await (0, promises_1.unlink)(externalPath);
        }
    });
    test('Renames types, routines, and global variables across the workspace', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An vehicle is an record.',
            'An sportive car is an vehicle.',
            'An car is an record with an byte called color.',
            'The current vehicle is an car.',
            'The target car is an car.',
            'To drive an car:',
            '  Exit.',
            'To test:',
            '  Drive the current vehicle.',
            '  Put the current vehicle into the target car.',
            '  Put 1 into the current vehicle\'s color.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const externalPath = (0, helper_1.getDocPath)('definitions/rename-test.plain');
        const externalUri = vscode.Uri.file(externalPath);
        await (0, promises_1.writeFile)(externalPath, 'An truck is an vehicle.\n', 'latin1');
        try {
            const renameAt = (offset, newName) => vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', docUri, document.positionAt(offset), newName);
            const typeRename = await renameAt(text.indexOf('vehicle') + 1, 'transport');
            assert.ok(typeRename);
            assert.equal(typeRename.get(docUri).length, 2);
            assert.equal(typeRename.get(externalUri).length, 1);
            const routineRename = await renameAt(text.indexOf('drive') + 2, 'drive');
            assert.ok(routineRename);
            assert.equal(routineRename.get(docUri).length, 2);
            const variableRename = await renameAt(text.indexOf('current vehicle') + 2, 'current automobile');
            assert.ok(variableRename);
            assert.equal(variableRename.get(docUri).length, 4);
            const fieldRename = await renameAt(text.indexOf('color') + 1, 'painting');
            assert.ok(fieldRename);
            assert.equal(fieldRename.get(docUri).length, 2);
        }
        finally {
            await (0, promises_1.unlink)(externalPath);
        }
    });
    // Types, fields, and global variables.
    test('Resolves the user-defined type whose name includes the primitive type word', async () => {
        await (0, helper_1.activate)(docUri);
        const source = [
            'An new byte is an byte.',
            'An character is an new byte.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        const document = await vscode.workspace.openTextDocument(docUri);
        const referenceOffset = document.getText().lastIndexOf('new byte') + 6;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(0, 3), new vscode.Position(0, 12)));
    });
    test('Resolves both the pointer base type and its pointed-to type', async () => {
        await (0, helper_1.activate)(docUri);
        const source = [
            'An character is an byte.',
            'An pointer is an record.',
            'An pchar is an pointer to an character.',
            'An index is an pchar.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const baseOffset = text.lastIndexOf('pointer');
        const baseDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(baseOffset + 2));
        assert.ok(baseDefinition);
        assert.equal(baseDefinition.length, 1);
        assert.deepEqual(baseDefinition[0].range, new vscode.Range(new vscode.Position(1, 3), new vscode.Position(1, 11)));
        const pointedTypeOffset = text.lastIndexOf('character') + 3;
        const pointedTypeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(pointedTypeOffset));
        assert.ok(pointedTypeDefinition);
        assert.equal(pointedTypeDefinition.length, 1);
        assert.deepEqual(pointedTypeDefinition[0].range, new vscode.Range(new vscode.Position(0, 3), new vscode.Position(0, 12)));
        const pcharOffset = text.lastIndexOf('pchar') + 2;
        const pcharDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(pcharOffset));
        assert.ok(pcharDefinition);
        assert.equal(pcharDefinition.length, 1);
        assert.deepEqual(pcharDefinition[0].range, new vscode.Range(new vscode.Position(2, 3), new vscode.Position(2, 8)));
    });
    test('Updates definition locations after declarations are moved', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An pchar is an pointer to an character.',
            'An index is an pchar.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const originalText = document.getText();
        const originalReferenceOffset = originalText.lastIndexOf('pchar') + 2;
        const originalDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(originalReferenceOffset));
        assert.ok(originalDefinition);
        assert.equal(originalDefinition.length, 1);
        assert.equal(originalDefinition[0].range.start.line, 2);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An index is an pchar.',
            'An pchar is an pointer to an character.'
        ].join('\n'));
        const text = document.getText();
        const pcharOffset = text.indexOf('pchar', text.indexOf('index')) + 2;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(pcharOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(3, 3), new vscode.Position(3, 8)));
    });
    test('Reuses parsed catalogs across requests and refreshes them after edits and renames', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An letter is an byte.',
            'An symbol is an letter.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const referenceOffset = text.lastIndexOf('letter') + 2;
        const requestDefinitions = () => vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
        const requestReferences = () => vscode.commands.executeCommand('vscode.executeReferenceProvider', docUri, document.positionAt(text.indexOf('letter') + 1), true);
        for (let request = 0; request < 2; request++) {
            const definitions = await requestDefinitions();
            assert.equal(definitions?.[0].range.start.line, 0);
            assert.equal((await requestReferences())?.length, 2);
            const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
            assert.deepEqual(symbols?.map(symbol => symbol.name), ['letter', 'symbol']);
        }
        const rename = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', docUri, document.positionAt(text.indexOf('letter') + 1), 'character');
        assert.equal(rename?.get(docUri).length, 2);
        const renamedDiagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        assert.ok(await vscode.workspace.applyEdit(rename));
        await renamedDiagnosticsUpdated;
        const renamedText = document.getText();
        const renamedDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(renamedText.lastIndexOf('character') + 2));
        assert.equal(renamedDefinitions?.[0].range.start.line, 0);
        const updatedSymbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        assert.deepEqual(updatedSymbols?.map(symbol => symbol.name), ['character', 'symbol']);
    });
    test('Builds type catalogs for small, medium, and large documents', async () => {
        await (0, helper_1.activate)(docUri);
        for (const size of [20, 1000, 6000]) {
            const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
            const source = Array.from({ length: size }, (_, index) => index === 0
                ? `An ${typeName(index)} is an record.`
                : `An ${typeName(index)} is an record with an ${typeName(index - 1)} called field.`).join('\n');
            await (0, helper_1.setTestContent)(source);
            await diagnosticsUpdated;
            const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
            assert.equal(symbols?.length, size);
            assert.equal(symbols?.[size - 1].children?.length, size > 1 ? 1 : 0);
            assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        }
    });
    test('Resolves long chains of derived types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const size = 6000;
        const source = Array.from({ length: size }, (_, index) => index === 0
            ? `An ${typeName(index)} is an record.`
            : `An ${typeName(index)} is an ${typeName(index - 1)}.`).join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        assert.equal(symbols?.length, size);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves the reference when the cursor is immediately after its final character', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An pchar is an pointer to an character.',
            'An index is an pchar.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const referenceOffset = text.lastIndexOf('pchar') + 'pchar'.length;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(2, 3), new vscode.Position(2, 8)));
    });
    test('Resolves plural scalar base names to their singular declarations', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An unit is an number.',
            'Some tens are 10 units.',
            'Some hundreds are 10 tens.',
            'An millisecond is an number.',
            'An second are 1000 milliseconds.',
            'An minute are 60 seconds.',
            'An hour are 60 minutes.',
            'An day are 24 hours.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const unitsOffset = text.indexOf('units') + 3;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(unitsOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].range.start.line, 1);
        const millisecondsOffset = text.indexOf('milliseconds') + 5;
        const millisecondDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(millisecondsOffset));
        assert.ok(millisecondDefinitions);
        assert.equal(millisecondDefinitions.length, 1);
        assert.equal(millisecondDefinitions[0].range.start.line, 4);
    });
    test('Accepts unsigned fractional scalar factors', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An inch is an number.',
            'An centimeter is 393701/1000000 inches.',
            'An millimeter is 1/10 centimeters.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const baseOffset = text.indexOf('inches', text.indexOf('centimeter'));
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(baseOffset + 3));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].range.start.line, 1);
    });
    test('Pluralizes only the last word in compound type names', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An duck house is an record.',
            'An Mary house are some duck houses.',
            'An conjunto are some Mary houses.',
            'An toothbrush is an record.',
            'An box of text are some toothbrushes.',
            'An osmosian point is an record.',
            'Some extra osmosian points are some osmosian points.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { reference: 'duck houses', declarationLine: 0 },
            { reference: 'Mary houses', declarationLine: 1 },
            { reference: 'toothbrushes', declarationLine: 3 },
            { reference: 'osmosian points', declarationLine: 5 }
        ];
        for (const testCase of cases) {
            const offset = text.lastIndexOf(testCase.reference) + 2;
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(definition, `Expected the definition for "${testCase.reference}".`);
            assert.equal(definition.length, 1, `Unexpected definition count for "${testCase.reference}".`);
            assert.equal(definition[0].range.start.line, testCase.declarationLine, `Unexpected declaration for "${testCase.reference}".`);
        }
    });
    test('Requires the final period and treats line breaks as whitespace', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An unit',
            'is an number.',
            'An incomplet is an number'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const completeNameOffset = text.indexOf('unit') + 3;
        const completeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(completeNameOffset));
        assert.ok(completeDefinition);
        assert.equal(completeDefinition.length, 1);
        const incompleteNameOffset = text.indexOf('incomplet') + 3;
        const incompleteDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(incompleteNameOffset));
        assert.deepEqual(incompleteDefinition, []);
    });
    test('Parses structure fields separated by commas and conjunctions', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An octet is an byte.',
            'An number is an record with',
            '  An octet called first byte,',
            '  An octet called second byte,',
            '  An octet called third byte and',
            '  An octet called fourth byte.',
            'An word is an record with',
            '  An byte called first byte and',
            '  An byte called last byte.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const fieldTypeOffsets = [...text.matchAll(/octet called/gu)]
            .map(match => match.index);
        assert.equal(fieldTypeOffsets.length, 4);
        for (const offset of fieldTypeOffsets) {
            const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset + 2));
            assert.ok(definitions);
            assert.equal(definitions.length, 1);
            assert.equal(definitions[0].range.start.line, 0);
        }
    });
    test('Parses singular and plural field markers and type names', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An unit is an record.',
            'An measure is an record with',
            '  An unit called base unit,',
            '  Some units called additional units and',
            '  An unit called final unit.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const pluralTypeOffset = text.indexOf('units called') + 3;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(pluralTypeOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].range.start.line, 0);
    });
    test('Resolves computed structure fields through their assigning function', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An position is an record.',
            'An spot is an record with An position called position X, An position called position Y.',
            'An rectangle is an record with An position called position X1, An position called position X2.',
            'The spot is an spot.',
            'To put a rectangle\'s center into an spot:',
            '  Put the rectangle\'s position X1 plus the rectangle\'s position X2 into the spot\'s position X.',
            'To consume an spot:',
            '  Exit.',
            'To do something with an rectangle:',
            '  Use the center of this rectangle.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves computed and nested fields through the list element', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An thing is an pointer to an thing record.',
            'An thing record is an record with',
            '  An thing called next thing and',
            '  An thing called previous thing.',
            'An number is an record.',
            'An twip is an number.',
            'An coordinate is an twip.',
            'An box is an record with',
            '  An coordinate called coordinate X and',
            '  An coordinate called coordinate Y.',
            'An spot is an record with',
            '  An coordinate called coordinate X and',
            '  An coordinate called coordinate Y.',
            'An polygon is an thing with some vertices.',
            'An vertex is an thing with',
            '  An box called box,',
            '  An coordinate called coordinate X,',
            '  An coordinate called coordinate Y,',
            '  An spot at the coordinate X.',
            'To put the center of a box into an spot: return.',
            'To center an polygon in an box:',
            '  Put the polygon\'s box\'s center\'s coordinate Y into an number.',
            'To assign an number to an second number: return.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const fieldOffset = document.getText().indexOf('polygon\'s box') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 16);
    });
    test('Reports invalid computed-field owners and unresolved computed fields', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An location is an record.',
            'An rectangle is an record.',
            'To put a byte\'s center into an location:',
            '  Exit.',
            'To put a polygon\'s radius into an location:',
            '  Exit.',
            'To calculate a rectangle\'s diameter into an location:',
            '  Exit.',
            'To do something with an rectangle:',
            '  Put the rectangle\'s diameter into an location.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('cannot own the computed field')));
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('Unknown computed field structure type "polygon"')));
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('Unknown structure field access')));
    });
    test.skip('Resolves whereabouts, magnitude, and target as type operators', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An pchar is an pointer to an character.',
            'An number is an record.',
            'An string is an record with',
            '  An first byte,',
            '  An last byte.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'The target is an string equal to "target".',
            'The magnitude is an string equal to "magnitude".',
            'The whereabouts is an string equal to "whereabouts".',
            'To do something with an character:',
            '  Put the character\'s whereabouts into an pchar called address.',
            '  Put "oi" into an string.',
            '  Put the string\'s magnitude into an number called size.',
            'To use an number:',
            '  Exit.',
            'To use an byte:',
            '  Exit.',
            'An pByte is an pointer to an first byte.',
            'To use an pByte:',
            '  Exit.',
            'To do something with an string:',
            '  Put the string\'s target into an byte called valor.',
            '  Put the string\'s magnitude into an number called size do character.',
            '  Put the string\'s first byte\'s whereabouts into an pchar called pchar.',
            '  Use the string\'s first byte\'s magnitude.',
            '  Use the string\'s first byte\'s target.',
            '  Use the string\'s first byte\'s whereabouts.',
            '  Write the string\'s target then the string\'s whereabouts then the string\'s magnitude to StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves target through derived pointer aliases in boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An byte address is an pointer to an byte.',
            'An pchar is an byte address.',
            'An number is an record.',
            'The character NULL is an byte equal to 0.',
            'To do something with an pchar:',
            '  If the pchar\'s target is the character null, exit.',
            'To decide if an byte is an other byte:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const predicateOffset = document.getText().indexOf('is the character') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 7);
    });
    test.skip('Matches pointer fields and derived scalar arguments in routine calls', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To put an byte into an string:',
            '  Put 1 into an char amount.',
            '  Point the string\'s first byte using the char amount.',
            '',
            'To point an pointer using an byte amount: exit.',
            '',
            'An string is an record with an first byte and an last byte.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An char amount is some twips.',
            'An twip is an number.',
            'An byte amount is an count.',
            'An count is an number.',
            'An number is an record.',
            'An pointer is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Point') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 4);
    });
    test.skip('Resolves whereabouts of the contiguous byte-array field', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An pchar is an pointer to an character.',
            'An coisa is an record with',
            '  123 bytes called dados.',
            'To do something with an coisa:',
            '  Put the coisa\'s dados\'s whereabouts into an pchar.',
            '  Use the coisa\'s dados\'s whereabouts.',
            'To use an pointer: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const fieldOffset = document.getText().lastIndexOf('coisa\'s dados') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 4);
    });
    test('Parses union fields introduced by at without absorbing the target into the field name', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an record with',
            '  An byte called byte inicial and',
            '  An byte called byte final.',
            'An number is an record with',
            '  An byte called first byte,',
            '  An byte called other byte,',
            '  An byte called third byte,',
            '  An byte called quarto byte,',
            '  An word called word of ordem inferior at the first byte,',
            '  An word called word of ordem superior at the third byte,',
            '  An word called palavra baixa at the first word,',
            '  An word called palavra alta at the other word,',
            '  An word called palavras baixas at the primeiros bytes,',
            '  An word called palavras altas at the últimos bytes.',
            'An medida is an number.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const unionTypeOffsets = [...text.matchAll(/word called/gu)]
            .map(match => match.index + 2);
        assert.equal(unionTypeOffsets.length, 6);
        for (const offset of unionTypeOffsets) {
            const unionTypeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(unionTypeDefinition);
            assert.equal(unionTypeDefinition.length, 1);
            assert.equal(unionTypeDefinition[0].range.start.line, 0);
        }
        const numberReferenceOffset = text.lastIndexOf('number') + 2;
        const numberDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(numberReferenceOffset));
        assert.ok(numberDefinition);
        assert.equal(numberDefinition.length, 1);
        assert.equal(numberDefinition[0].range.start.line, 3);
    });
    test('Accepts byte arrays and reports arrays of other element types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record with',
            '  4 bytes,',
            '  4 palavras.',
            'An example type is an record with',
            '  32 bytes called test bytes.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Error);
        assert.equal(diagnostics[0].message, 'Only contiguous arrays of byte are supported.');
        assert.deepEqual(diagnostics[0].range, new vscode.Range(new vscode.Position(2, 4), new vscode.Position(2, 12)));
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const namedByteArray = symbols?.find(symbol => symbol.name === 'example type')
            ?.children?.find(symbol => symbol.name === 'test bytes');
        assert.ok(namedByteArray);
        assert.equal(namedByteArray.detail, '32 bytes');
    });
    test('Keeps named byte fields separate from neighboring byte arrays', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An record of exemplo is an record with',
            '  3 bytes,',
            '  An byte called x,',
            '  1 byte.',
            '',
            'An new record of exemplo is an record with',
            '  3 bytes,',
            '  1 byte called x,',
            '  1 byte.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Infers field names and resolves type aliases from their longest suffix', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An octeto is an byte.',
            'An string is an record.',
            'An number is an record with',
            '  An first byte,',
            '  An other byte,',
            '  An third byte and',
            '  An quarto byte.',
            'An box is an record with An first\tocteto and An octeto called explícito.',
            'An person is an record with',
            '  An string and',
            '  An number.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const byteAliasOffset = text.indexOf('first octeto') + 10;
        const byteDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(byteAliasOffset));
        assert.ok(byteDefinition);
        assert.equal(byteDefinition.length, 1);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An repetida is an record with',
            '  An byte,',
            '  An byte.',
            'An palavra is an record.',
            'An inválida is an record with',
            '  An field nil and',
            '  An palavra of ordem inferior.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 3);
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('Duplicate field name')));
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.includes('No type matches field alias')).length, 2);
    });
    test('Treats complete multi-word field names as the single definition reference', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an record.',
            'An word of ordem inferior is an word.',
            'An word of ordem superior is an word.',
            'An number is an record with',
            '  An word called word of ordem inferior,',
            '  An word called word of ordem superior.',
            'An record of exemplo is an record with',
            '  An number,',
            '  An other number.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const lowerFieldName = text.indexOf('word of ordem inferior', text.indexOf('An word called'));
        for (const word of ['word', 'of', 'ordem', 'inferior']) {
            const wordOffset = text.indexOf(word, lowerFieldName);
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(wordOffset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, 1);
        }
        const inferredNameStart = text.lastIndexOf('other number');
        for (const word of ['other', 'number']) {
            const wordOffset = text.indexOf(word, inferredNameStart);
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(wordOffset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, 3);
        }
    });
    test('Parses reference field markers as field terminators, not navigable names', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An marcador do pdf is an record.',
            'An pdf state is an record with',
            '  An marcador do pdf called marcador (reference),',
            '  An other number (reference) and',
            '  An number called number armazenado.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const markerOffset = text.indexOf('(reference)') + 3;
        const markerDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(markerOffset));
        assert.deepEqual(markerDefinition, []);
        const fieldNameOffset = text.indexOf('marcador (reference)') + 2;
        const fieldNameDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldNameOffset));
        assert.ok(fieldNameDefinition);
        assert.equal(fieldNameDefinition.length, 1);
        assert.equal(fieldNameDefinition[0].range.start.line, 1);
        const inferredTypeOffset = text.indexOf('other number') + 2;
        const inferredTypeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(inferredTypeOffset));
        assert.ok(inferredTypeDefinition);
        assert.equal(inferredTypeDefinition.length, 1);
        assert.equal(inferredTypeDefinition[0].range.start.line, 0);
        const referenceOnlyNameOffset = text.indexOf('(reference)', text.indexOf('other number')) - 2;
        const referenceOnlyFieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOnlyNameOffset));
        assert.ok(referenceOnlyFieldDefinition);
        assert.equal(referenceOnlyFieldDefinition.length, 1);
        assert.equal(referenceOnlyFieldDefinition[0].range.start.line, 0);
    });
    test('Reports unknown base types without ignoring accent differences', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An dígito binário is an byte.',
            'An character is an digito binario.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Error);
        assert.equal(diagnostics[0].message, 'Unknown base type "digito binario".');
        const misspelledStart = document.getText().lastIndexOf('digito binario');
        assert.deepEqual(diagnostics[0].range, new vscode.Range(document.positionAt(misspelledStart), document.positionAt(misspelledStart + 'digito binario'.length)));
        const misspelledOffset = misspelledStart + 3;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(misspelledOffset));
        assert.deepEqual(definition, []);
    });
    test('Parses global variables into the separate catalog from types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An color is an record.',
            'An aba is an record.',
            'An number is an record.',
            'The color do ambiente of trabalho is an color.',
            'The aba atual is an aba.',
            'The number is an number.',
            'THE CORES DO AMBIENTE ARE SOME CORES.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const sameNamedTypeOffset = document.getText().lastIndexOf('number') + 2;
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(sameNamedTypeOffset));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 2);
    });
    test('Reports global variables with unknown types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)('The color atual is an color nil.');
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].message, 'Unknown global variable type "color nil".');
    });
    test('Recognizes initialized global variables with supported literal forms', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An fraction is an record.',
            'An string is an record.',
            'An byte is an record.',
            'An hex string is an record.',
            'An flag is an record.',
            'The fraction simples is an fraction equal to 123.',
            'The fraction negativa is an fraction equal to -67.',
            'The razão is an fraction equal to +9/-5.',
            'The number mixed is an fraction equal to -2+-7/-1.',
            'The código is an hex string equal to $BeBaC0cA.',
            'The server SMTP is an string equal to "localhost".',
            'The text citado is an string equal to "Ele disse:""Olá. João""".',
            'The quote sign are an byte equal to 34.',
            "The letter 'É' maiúscula is an byte equal to 201.",
            "The 'É' maiúsculo is an byte equal to 201."
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Recognizes null literals in initializers, assignments, process arguments, and conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'The pointer nil is an pointer equal to nil.',
            'To consuma an pointer:',
            '  Exit.',
            'To do something with an pointer:',
            '  Put nil to the pointer.',
            '  Use nil.',
            '  Processe "lib.dll" "consume" with nil and nil and nil and nil and nil and nil and nil and nil.',
            '  If the pointer is nil, exit.',
            'To decide if an pointer is an other pointer:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Reports invalid initialized global variable literals', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An fraction is an record.',
            'An string is an record.',
            'The out of range is an fraction equal to 2147483648.',
            'The sintaxe incorreta is an fraction equal to 2-7/1.',
            'The string_with_tab is an string equal to "text\ttab".'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 3);
        assert.ok(diagnostics.every(diagnostic => diagnostic.message === 'Invalid global variable initializer.'));
    });
    test('Infers global variable types from abbreviated initializers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'The biggest number is 2147483647.',
            'The number pi is 355/113.',
            'The server SMTP is "localhost".',
            'The quote sign are 34.',
            'The text CRLF is $0D0A.',
            'The flag of problemas is 0.',
            'The number negative is -2147483648.',
            'The number mixed is -2+-7/-1.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const integerLiteralOffset = document.getText().indexOf('34');
        const literalDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(integerLiteralOffset));
        assert.deepEqual(literalDefinition, []);
    });
    test('Parses fields in global structure variables using the type field rules', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An address is an record.',
            'An flag is an record.',
            'An flag of errors is an record.',
            'An message of error is an record.',
            'An listagem is an record.',
            'The compilador is an record with',
            '  An address called address of the pasta,',
            '  An flag of errors,',
            '  An message of error and',
            '  An listagem (reference).'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const inferredAliasOffset = text.indexOf('flag of errors') + 13;
        const aliasDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(inferredAliasOffset));
        assert.ok(aliasDefinition);
        assert.equal(aliasDefinition.length, 1);
        assert.equal(aliasDefinition[0].range.start.line, 2);
        const explicitlyNamedTypeOffset = text.indexOf('address called') + 2;
        const explicitlyNamedDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(explicitlyNamedTypeOffset));
        assert.ok(explicitlyNamedDefinition);
        assert.equal(explicitlyNamedDefinition.length, 1);
        assert.equal(explicitlyNamedDefinition[0].range.start.line, 0);
        const referenceMarkerOffset = text.indexOf('(reference)') + 4;
        const referenceMarkerDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceMarkerOffset));
        assert.deepEqual(referenceMarkerDefinition, []);
    });
    test('Ignores line and block comments while preserving source navigation ranges', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record. \\ comment with ponto.',
            'An string is an record.',
            'An word is an record with',
            '  An byte called byte [comment. and is an type] inicial and',
            '  An number.',
            'The compilador is an record with',
            '  An number called contador [comment with ponto.].',
            'The message is an string equal to "text [literal] \\ literal". \\ comment final.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const numberOffset = text.indexOf('number', text.indexOf('An number.'));
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(numberOffset + 2));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 0);
        const commentOffset = text.indexOf('[comment', text.indexOf('An byte called'));
        const commentDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(commentOffset + 3));
        assert.deepEqual(commentDefinition, []);
    });
    test('Reports non-printable characters in comments except line-comment terminators', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const source = [
            'An number is an record [TAB\tCR\rLF\n]. \\ comment of linha\r\n',
            'The medida is an number.'
        ].join('');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const blockStart = text.indexOf('[');
        const blockEnd = text.indexOf(']', blockStart);
        const expectedOffsets = [];
        for (let offset = blockStart + 1; offset < blockEnd; offset++) {
            if (/[\p{Cc}]/u.test(text[offset])) {
                expectedOffsets.push(offset);
            }
        }
        assert.ok(expectedOffsets.length >= 3);
        assert.equal(diagnostics.length, expectedOffsets.length);
        assert.ok(diagnostics.every(diagnostic => diagnostic.message === 'Non-printable characters are not allowed in comments.'));
        assert.ok(diagnostics.every(diagnostic => expectedOffsets.some(offset => document.positionAt(offset).line === diagnostic.range.start.line)));
        const secondTypeOffset = text.lastIndexOf('number') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(secondTypeOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 0);
    });
    // Routine signatures and name resolution.
    test('Parses routine aliases, named and inferred parameters, and return types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To calcule the IMC of the user using an number called weight and an other number returning an number called IMC:',
            '  código normal of the corpo of the rotina',
            'To Baz;',
            'To Bar;',
            'To Foo:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const parameterOffsets = [
            text.indexOf('number called weight') + 2,
            text.indexOf('other number') + 10,
            text.lastIndexOf('number called IMC') + 2
        ];
        for (const offset of parameterOffsets) {
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, 0);
        }
    });
    test('Matches routine calls with an explicit return destination', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An number is an record.',
            'An char amount is an number.',
            'An other char amount is an number.',
            'An hex string is an record.',
            'An tabela of tradução is an hex string.',
            'To compare an string with an other string using an char amount and an other char amount returning an number:',
            '  Compare the string with the other string using the char amount and the other char amount and the tabela of caracteres minúsculos ascii returning the number.',
            'To compare an string with an other string using an char amount and an other char amount and an tabela of tradução returning an number: exit.',
            'The tabela of caracteres minúsculos ascii is an tabela of tradução equal to $0.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Compare the string') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 8);
    });
    test('Ends routine bodies at following top-level declarations and routine headers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An byte is an record.',
            'To Foo:',
            '  corpo of the rotina sem delimitador of bloco',
            'An identifier is an byte.',
            'To Bar:',
            '  corpo of the other rotina',
            'The global variable is an identifier.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const referenceOffset = text.lastIndexOf('identifier') + 4;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Reports unknown types used in routine parameters and return values', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)('To call using an null type called entrada returning an saída nil:\n  any statement.');
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.includes('Unknown routine parameter type')).length, 2);
    });
    test('Reports reserved words in type and global variable identifiers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An type using reservado is an record.',
            'The variável returning reservado is an type using reservado.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 2);
        assert.ok(diagnostics.every(diagnostic => diagnostic.message.includes('cannot be used in an identifier')));
    });
    test('Allows reserved words joined by hyphens, slashes, or apostrophes', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'The character EM is an byte equal to 25.',
            'The letter E maiúscula is an byte equal to 69.',
            "The 'E' maiúsculo is an byte equal to 69.",
            'The and minúsculo is an byte equal to 101.',
            'The sinal of plus-ou-menos is an byte equal to 177.',
            'The little-and-acute byte is an byte equal to 233.',
            'The tecla E/and is an tecla equal to 69.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics.filter(diagnostic => diagnostic.message.includes('cannot be used in an identifier')), []);
    });
    test('Restricts punctuation in type and global variable identifiers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An type: inválido is an record.',
            'An type is an record.',
            'The variável; inválida is an type.',
            'To name alternativo;',
            'To name principal:'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const errors = diagnostics.filter(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error);
        assert.equal(errors.length, 2);
        assert.ok(errors.some(diagnostic => diagnostic.message === 'The character ":" cannot appear in an identifier.'));
        assert.ok(errors.some(diagnostic => diagnostic.message === 'The character ";" cannot appear in an identifier.'));
    });
    test('Resolves routine calls with arguments and prioritizes exact in the-parameter names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To Foo:',
            '  Bar 123.',
            'To Bar an number:',
            '  Baz the number.',
            '  Baz este number.',
            'To Baz an number:',
            '  Write este number to StdOut.',
            'To Baz the number:',
            '  Write 456 to StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { reference: 'Bar 123', expectedLine: 3 },
            { reference: 'Baz the number', expectedLine: 8 },
            { reference: 'Baz este number', expectedLine: 6 }
        ];
        for (const testCase of cases) {
            const offset = text.indexOf(testCase.reference) + 1;
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, testCase.expectedLine);
        }
    });
    test('Uses as and like to type routine arguments without changing variables', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An nibble is an byte.',
            'An nibble string is an byte.',
            'An string is an record.',
            'To receive an byte:',
            '  Exit.',
            'To receive an nibble string:',
            '  Exit.',
            'To receive an string:',
            '  Exit.',
            'To test with an string:',
            '  Receive the string as an nibble.',
            '  Receive the string like an nibble string.',
            '  Receive the string.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const calls = [
            { reference: 'Receive the string as', expectedLine: 3 },
            { reference: 'Receive the string like', expectedLine: 5 },
            { reference: 'Receive the string.', expectedLine: 7 }
        ];
        for (const testCase of calls) {
            const offset = text.indexOf(testCase.reference, text.indexOf('test'));
            const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset + 2));
            assert.ok(definitions);
            assert.equal(definitions.length, 1);
            assert.equal(definitions[0].range.start.line, testCase.expectedLine);
        }
    });
    test('Uses parenthetical header qualifiers to distinguish routines', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An box is an record.',
            'The window is an box.',
            'To center an box:',
            '  Exit.',
            'To center an box (horizontally):',
            '  Exit.',
            'To center an box (vertically):',
            '  Exit.',
            'To finalize (loop an string',
            '  decodifique):',
            '  Exit.',
            'To test:',
            '  Center the window.',
            '  Center the window (horizontally).',
            '  Center the window (vertically).',
            '  Finalize (loop an string',
            '    decodifique).'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { reference: 'Center the window.', expectedLine: 2 },
            { reference: 'Center the window (horizontally)', expectedLine: 4 },
            { reference: 'Center the window (vertically)', expectedLine: 6 },
            { reference: 'Finalize (loop an string', expectedLine: 8 }
        ];
        for (const testCase of cases) {
            const offset = text.indexOf(testCase.reference, text.indexOf('test'));
            const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset + 2));
            assert.ok(definitions);
            assert.equal(definitions.length, 1);
            assert.equal(definitions[0].range.start.line, testCase.expectedLine);
        }
    });
    test('Emits the hint when the routine body contains in the statements', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)('To vazia:\n  [apenas comment]');
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Hint);
        assert.ok(diagnostics[0].message.includes('has in the statements'));
    });
    test('Diagnoses equivalent alternate headers and hints on colon-terminated aliases', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To foo an number called quantidade;',
            'To bar an number called valor;',
            'To foo an number called count:',
            '  any statement.',
            'To baz:',
            'To qux:',
            '  any statement.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const equivalentHeaderDiagnostics = diagnostics.filter(diagnostic => diagnostic.message.includes('semantically equivalent'));
        assert.equal(equivalentHeaderDiagnostics.length, 1);
        assert.equal(equivalentHeaderDiagnostics[0].severity, vscode.DiagnosticSeverity.Error);
        const colonTerminatorHints = diagnostics.filter(diagnostic => diagnostic.message.includes('Consecutive primary routine headers'));
        assert.equal(colonTerminatorHints.length, 1);
        assert.equal(colonTerminatorHints[0].severity, vscode.DiagnosticSeverity.Hint);
        assert.equal(colonTerminatorHints[0].range.start.line, 5);
    });
    test('Keeps argument prepositions significant in alternate routine headers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To choose an number from an other number para an third number;',
            'To choose an number between an other number and an third number: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.equal(vscode.languages.getDiagnostics(docUri).filter(diagnostic => diagnostic.message.includes('semantically equivalent')).length, 0);
    });
    test('Resolves routine calls using their argument prepositions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An bola is an record.',
            'An mesa is an record.',
            'The bola is an bola.',
            'The mesa is an mesa.',
            'To do something with an bola and an mesa:',
            '  Put the bola over the mesa.',
            'To put an bola an mesa:',
            '  Exit.',
            'To put an bola at an mesa:',
            '  Exit.',
            'To put an bola over an mesa:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Put the bola over the mesa') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 10);
    });
    test('Resolves nested field arguments after routine prepositions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An thing is an record.',
            'An quora is an thing.',
            'An terminal is an record with some quoras.',
            'To adicione an quora para an terminal:',
            '  Acrescente the quora para the terminal\'s quora.',
            '  If the terminal não is totalmente preenchido, exit.',
            'To acrescente an quora para an other quora:',
            '  Exit.',
            'To decide if an terminal is totalmente preenchido:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Hints when primary routine headers follow an alternate header without the body', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To baz;',
            'To bar:',
            'To foo:'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const consecutiveHeaderHints = diagnostics.filter(diagnostic => diagnostic.message.includes('Consecutive primary routine headers'));
        assert.equal(consecutiveHeaderHints.length, 1);
        assert.equal(consecutiveHeaderHints[0].severity, vscode.DiagnosticSeverity.Hint);
        assert.equal(consecutiveHeaderHints[0].range.start.line, 1);
    });
    // Process instructions and memory management.
    test('Requires hexadecimal literals after the Intel instruction', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To run:',
            '  Intel $8B8508000000.',
            '  Intel the letter.',
            '  Intel 123.',
            '  Intel "oi".',
            '  Intel.',
            'To decodifique the letter:',
            '  Write "letter" to StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const decodeErrors = diagnostics.filter(diagnostic => diagnostic.message === 'Expected the hexadecimal literal after "Intel".');
        assert.equal(decodeErrors.length, 4);
        assert.ok(decodeErrors.every(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error));
        assert.deepEqual(diagnostics.filter(diagnostic => diagnostic.message.includes('has in the statements')), []);
    });
    test('Push accepts numeric literals and numeric variables only', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an byte.',
            'An word duplo is an word.',
            'An number is an byte.',
            'An count is an number.',
            'An string is an record.',
            'To run using an byte called octeto, an word duplo called palavra, an count called quantidade and an string called text:',
            '  Push 123.',
            '  Push $7B.',
            '  Push the octeto.',
            '  Push the palavra.',
            '  Push the quantidade.',
            '  Push the text.',
            '  Push the variável nil.',
            '  Push.',
            'To empilhe an number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Push" only accepts variables of type "byte", "word", or "number".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.startsWith('Unknown variable "') &&
            diagnostic.message.endsWith('" after "Push".')).length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Expected the numeric literal or the definite-article variable after "Push".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Push" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
    });
    test('Recognizes Allocate memory for on list variables and types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An thing is an pointer to an thing record.',
            'An thing record is an record.',
            'An versículo is an thing.',
            'Some things are an record.',
            'An picture is an thing.',
            'The picture is an picture.',
            'To faça algumas alocações:',
            '  Allocate memory for an versículo.',
            '  Allocate memory for some things.',
            '  Allocate memory for the picture.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Uses Destroy as the built-in for list variables without overriding user routines', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An thing is an record.',
            'An catálogo is an thing.',
            'Some things are an record.',
            'An number is an record.',
            'The referência is an catálogo.',
            'The contador is an number.',
            'To libere:',
            '  Allocate memory for some things.',
            '  Destroy the things.',
            '  Destroy the referência.',
            '  Destroy the contador.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Destroy the contador".').length, 1);
        assert.equal(diagnostics.length, 1);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const builtInTargetOffset = text.indexOf('Destroy the referência') + 'Destroy the '.length;
        const variableDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(builtInTargetOffset));
        assert.ok(variableDefinition);
        assert.equal(variableDefinition.length, 1);
        assert.equal(variableDefinition[0].range.start.line, 4);
    });
    test('Prefers the user-defined Destroy routine over list deallocation', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An thing is an record.',
            'An catálogo is an thing.',
            'To do something with an catálogo:',
            '  Destroy the catálogo.',
            'To destroy an catálogo: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const customCallOffset = document.getText().indexOf('Destroy the catálogo') + 2;
        const routineDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(customCallOffset));
        assert.ok(routineDefinition);
        assert.equal(routineDefinition.length, 1);
        assert.equal(routineDefinition[0].range.start.line, 4);
    });
    test('Declares plural-type routine arguments as implicit local variables', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An thing is an record.',
            'An coisa is an thing.',
            'To run:',
            '  Faça algo with some coisas.',
            '  Destroy as coisas.',
            'To do something with some coisas: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const variableOffset = text.indexOf('Destroy as coisas') + 'Destroy as '.length + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(variableOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Allows repeated implicit output type names in Processe address arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An código of the color is an record.',
            'An color is an record.',
            'An word is an record.',
            'To converta an código of the color para an color:',
            '  Processe "shlwapi.dll" "ColorRGBToHLS" with',
            '    The código of the color and [clrRGB]',
            '    The whereabouts duma word [*pwHue]',
            '    and The whereabouts duma other word [*pwLuminance]',
            '    and The whereabouts dum third word. [*pwSaturation]',
            '  Use the other word.',
            '  Use the third word.',
            'To use an word: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const variablesToCheck = [
            ['other word', 7],
            ['third word', 8]
        ];
        for (const [name, declarationLine] of variablesToCheck) {
            const referenceOffset = document.getText().lastIndexOf(name) + 2;
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, declarationLine);
        }
    });
    test('Declares an allocated local variable for later routine calls', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To adicione an name para some alternativas:',
            '  Allocate memory for an alternativa.',
            '  Acrescente the alternativa para as alternativas.',
            'To put an string para an other string:',
            '  Exit.',
            'To acrescente an thing in some things:',
            '  Exit.',
            'The alternativas are some alternativas.',
            'An alternativa is an thing.',
            'An pointer is an record with 4 bytes.',
            'An thing is an pointer to an thing record.',
            'An thing record is an record with',
            '  An thing called next thing and',
            '  An thing called previous thing.',
            'Some things are an record with',
            '  An thing called thing inicial and',
            '  An thing called thing final.',
            'An string is an record.',
            'An name is an byte.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const callOffset = text.indexOf('the alternativa para') + 4;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 1);
        const routineCallOffset = text.indexOf('Acrescente the alternativa') + 2;
        const routineDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(routineCallOffset));
        assert.ok(routineDefinition);
        assert.equal(routineDefinition.length, 1);
        assert.equal(routineDefinition[0].range.start.line, 5);
    });
    test('Validates list types and variables passed to Allocate memory for', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An thing is an pointer to an thing record.',
            'An thing record is an record.',
            'Some things are an record.',
            'An number is an record.',
            'The count is an number.',
            'To faça alocações:',
            '  Allocate memory for some things.',
            '  Allocate memory for the count.',
            '  Allocate memory for an variável desconhecida.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Allocate memory for" only accepts variables and types based on "pointer", "thing", or "things".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Unknown variable or type "variável desconhecida" after "Allocate memory for".').length, 1);
    });
    test('Resolves routine addresses through Direcione, Aponte, and Redirecione', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An pointer of rotina is an pointer.',
            'To demonstre the direcionamentos:',
            '  Direcione an pointer of rotina para the rotina faça alguma coisa.',
            '  Aponte an pointer of rotina para the rotina faça alguma coisa.',
            '  Redirecione an pointer of rotina para the rotina faça alguma coisa.',
            'To compatibly faça alguma coisa:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const routineNameOffset = text.indexOf('Direcione an pointer of rotina para the rotina') +
            'Direcione an pointer of rotina para the rotina '.length + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(routineNameOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 6);
    });
    test('Resolves routine addresses stored in structure fields with arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An WNDCLASS is an record with',
            '  An pointer called lpfnWndProc.',
            'The classe of the window is an WNDCLASS.',
            'An program window is an number.',
            'An wParam is an number.',
            'An lParam is an number.',
            'An number is an record.',
            'To inicialize the program window:',
            '  Redirecione window class\'s lpfnWndProc to the routine gerencie as mensagens do Windows using an program window and an number called message and an wParam and an lParam.',
            'To compatibly gerencie as mensagens do Windows using an program window and an number called message and an wParam and an lParam:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const statementOffset = text.indexOf('Redirecione');
        const fieldOffset = text.indexOf('lpfnWndProc', statementOffset);
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Requires routine addresses to use pointer types and compatible routines', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An number is an record.',
            'To demonstre the direcionamentos:',
            '  Direcione an number para the rotina faça alguma coisa.',
            'To faça alguma coisa:',
            '  Exit.',
            'To redirecione:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Direcione" only accepts types based on "pointer".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Routine "faça alguma coisa" must be declared with "compatibly" to provide its address.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.includes('No compatible routine found')).length, 0);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Redirecione" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
    });
    test('Parses internal and external Processe instructions with arguments and returns', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An bipe is an byte.',
            'An pointer is an byte.',
            'An record of exemplo is an record with',
            '  An pointer called pointer of função.',
            'The record is an record of exemplo.',
            'To foo:',
            '  Processe the pointer of função desta record.',
            'To bar using an number:',
            '  Processe the pointer of função desta record with 1 and the number returning an number called resultado.',
            '  Push the resultado.',
            'To baz:',
            '  Processe the pointer of função desta record returning an number.',
            '  Push the number.',
            'To feche the área of transferência:',
            '  Processe "user32.dll" "CloseClipboard".',
            'To emita an bipe using an number called valor:',
            '  Processe "user32.dll" "MessageBeep" with the valor returning an number called resultado.',
            '  Push the resultado.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const fieldOffset = text.indexOf('pointer of função desta record') + 2;
        const fieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(fieldDefinition);
        assert.equal(fieldDefinition.length, 1);
        assert.equal(fieldDefinition[0].range.start.line, 4);
        const returnTypeOffset = text.indexOf('number called resultado') + 2;
        const returnTypeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(returnTypeOffset));
        assert.ok(returnTypeDefinition);
        assert.equal(returnTypeDefinition.length, 1);
        assert.equal(returnTypeDefinition[0].range.start.line, 0);
    });
    test('Accepts whereabouts of the newly declared type as the Processe argument', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An status of error is an record.',
            'The number identifier do fluxo of entrada padrão is an number equal to 0.',
            'To obtenha the modo do console:',
            '  Processe "kernel32.dll" "GetConsoleMode" with',
            '    The number identifier do fluxo of entrada padrão and',
            '    The whereabouts dum number called modo do console',
            '    Retornando an status of error.',
            '  Put 1 para the modo do console.',
            'To obtenha the address of an byte:',
            '  Processe "kernel32.dll" "GetConsoleMode" with',
            '    The whereabouts dum byte called byte address.',
            'To consuma esse byte:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Stores the Processe return value in an existing routine parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'The total global is an number equal to 0.',
            'An fraction is an record with',
            '  An number called numerador and',
            '  An number called denominador.',
            'To multiply an number by an fraction:',
            '  Processe "kernel32.dll" "MulDiv" returning the number.',
            'To atualize:',
            '  Processe "kernel32.dll" "GetTickCount" returning the total global.',
            'To crie an number:',
            '  Exit.',
            'To use:',
            '  Crie an number called valor local.',
            '  Processe "kernel32.dll" "GetTickCount" returning the valor local.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const returnedParameterOffset = document.getText().lastIndexOf('the number') + 3;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(returnedParameterOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 5);
    });
    test('Reserves Processe in routine names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To call:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Processe" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
    });
    // Returns, local variables, and expressions.
    test('Allows bare Exit statements and rejects values and routine names using the keyword', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To exemplo:',
            '  Exit.',
            '  Exit 0.',
            '  Exit the number.',
            '  Exit falso.',
            'To exit alguma coisa:',
            '  Write "test" to StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const returnValueErrors = diagnostics.filter(diagnostic => diagnostic.message === '"Exit" does not accept the value or variable.');
        assert.equal(returnValueErrors.length, 3);
        assert.ok(returnValueErrors.every(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error));
        const reservedNameErrors = diagnostics.filter(diagnostic => diagnostic.message === '"Exit" is the reserved statement keyword and cannot be used in the routine name.');
        assert.equal(reservedNameErrors.length, 1);
        assert.equal(reservedNameErrors[0].severity, vscode.DiagnosticSeverity.Error);
    });
    test('Requires boolean functions to return sim or não with Diga', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To decide if válido:',
            '  If an condição for verdadeira, say yes.',
            'To decide if inválido:',
            '  Diga talvez.',
            'To decide if sem resposta:',
            '  Write "sem retorno" to StdOut.',
            'To decide if vazio:'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Diga" requires the boolean literal "sim" or "não".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Boolean functions should contain the valid "Say yes" or "Say in the" statement.').length, 3);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.includes('has no statements')).length, 1);
    });
    test('Parses boolean headers with additional predicate verbs', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An byte address is an pointer to an byte.',
            'An index is an byte address.',
            'An string is an record.',
            'An thing is an record.',
            'An box of text is an thing.',
            'An pointer is an record.',
            'To decide if an index ultrapassou the fim of an string:',
            '  Intel $0.',
            'To decide if an pointer existe:',
            '  Intel $0.',
            'To decide if an string termina with an other string:',
            '  Intel $0.',
            'To decide if an string começa with an other string:',
            '  Intel $0.',
            'To decide if an string começa with an byte:',
            '  Intel $0.',
            'To decide if an string termina with an byte:',
            '  Intel $0.',
            'To decide if an box of text pode ser refeita:',
            '  Intel $0.',
            'To decide if an box of text pode ser desfeita:',
            '  Intel $0.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics.filter(diagnostic => diagnostic.message === 'Routine name is required.' ||
            diagnostic.message.startsWith('Unknown routine parameter type ')), []);
    });
    test('Allows boolean functions with Intel instructions to manage their own return', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To decide if codificado:',
            '  Intel $C7C001000000.',
            '  Intel $8B9D08000000.',
            'To decide if text:',
            '  Write "Intel" to StdOut.',
            'To decide if comment:',
            '  Write "test" to StdOut. \\ Intel $C7C001000000'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Boolean functions should contain the valid "Say yes" or "Say in the" statement.').length, 2);
    });
    test('Rejects Diga in ordinary routines and routine names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To say yes:',
            '  Say yes.',
            'To comum:',
            '  Say in the.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Diga" can only be used in the boolean function.').length, 2);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Diga" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
    });
    test('Preserves routine variables with original-name bindings', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'The valor global is an number.',
            'To crie an number:',
            '  Exit.',
            'To normalize an number:',
            '  Exit.',
            'To subdivida an number called valor and an number called quantidade:',
            '  Privatize the valor.',
            '  Privatize the quantidade.',
            '  Desloque the valor 16 bits para the direita.',
            '  Privatize the valor.',
            '  Privatize the variável nil.',
            '  Privatize number.',
            'To test:',
            '  Crie an number called valor local.',
            '  Privatize the valor local.',
            '  Privatize the valor global.',
            '  Normalize the valor local original.',
            '  Normalize the valor global original.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const preserveErrors = diagnostics.filter(diagnostic => diagnostic.message === '"Privatize" must be followed by the definite article and the name of the variable.');
        assert.equal(preserveErrors.length, 2);
        assert.ok(preserveErrors.every(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error));
        const document = await vscode.workspace.openTextDocument(docUri);
        for (const testCase of [
            { name: 'valor local original', expectedLine: 14 },
            { name: 'valor global original', expectedLine: 1 }
        ]) {
            const offset = document.getText().lastIndexOf(testCase.name);
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, testCase.expectedLine);
        }
    });
    test('Reserves Privatize in routine names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To privatize an number:',
            '  Write "test" to StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Privatize" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
    });
    test('Parses arithmetic assignment operators from left to right', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To do something with an number and an other number:',
            '  Put the number plus 2 menos 1 vezes the number dividido for 2 para the other number.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Parses unary numeric signs and fraction division in assignments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An fraction is an record.',
            'To run with an number, an other number, an fraction:',
            '  Put - the number para the other number.',
            '  Put + the number para the other number.',
            '  Put the number / the other number para the fraction.',
            '  Put the number / 123 para the fraction.',
            '  Put 456 / the other number para the fraction.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Parses both string concatenation operators in output expressions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To do something:',
            '  Write "Olá, " then the name then the overnome seguido of "!" to StdOut.',
            '  Write "then seguido of" then "!" to StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Declares local variables through routine-call arguments and resolves their types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To foo:',
            '  bar 42.',
            '  bar an number called count.',
            '  baz the count.',
            '  bar an other number.',
            '  baz the other number.',
            '  Put 123 para an number called valor of exemplo.',
            'To bar an number:',
            '  Exit.',
            'To baz an number:',
            '  Exit.',
            'To put an number para an other number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { call: 'bar 42', expectedLine: 8 },
            { call: 'bar an number called count', expectedLine: 8 },
            { call: 'baz the count', expectedLine: 10 },
            { call: 'bar an other number', expectedLine: 8 },
            { call: 'baz the other number', expectedLine: 10 },
            { call: 'Put 123', expectedLine: 12 }
        ];
        for (const testCase of cases) {
            const offset = text.indexOf(testCase.call) + 1;
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(definition, testCase.call);
            assert.equal(definition.length, 1, testCase.call);
            assert.equal(definition[0].range.start.line, testCase.expectedLine, testCase.call);
        }
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Declares the local variable from one routine argument without consuming later arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To adicione an string para some conjuntos of text:',
            '  Crie an conjunto of text using the string.',
            '  Acrescente the conjunto of text para the conjuntos of text.',
            'To crie an conjunto of text using an string:',
            '  Exit.',
            'To acrescente an thing para some things:',
            '  Exit.',
            'An thing is an record.',
            'An conjunto of text is an thing with an string.',
            'An character is an byte.',
            'An pointer is an record with 4 bytes.',
            'An byte address is an pointer to an byte.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An string is an record with',
            '  An first byte and',
            '  An last byte.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Declares multiple local variables from separate routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an record with',
            '  An byte called byte inicial and',
            '  An byte called byte final.',
            'An word of ordem inferior is an word.',
            'An word of ordem superior is an word.',
            'An number is an record with',
            '  An byte called first byte,',
            '  An byte called other byte,',
            '  An byte called third byte,',
            '  An byte called quarto byte,',
            '  An word of ordem inferior at the first byte,',
            '  An word of ordem superior at the third byte.',
            'An string is an record.',
            'An nibble string is an string.',
            'To converta an number para an nibble string:',
            '  Subdivida the number in an word and an other word.',
            '  Converta the word para the nibble string.',
            '  Converta the other word para an other nibble string.',
            '  Acrescente the other nibble string para the nibble string.',
            'To subdivida an number in an word and an other word:',
            '  Exit.',
            'To acrescente an string para an other string:',
            '  Exit.',
            'To converta an word para an nibble string:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves routine parameter types for rounded-box phrases', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An twip is an number.',
            'An coordinate is some twips.',
            'An pair is an record.',
            'An spot is an pair with',
            '  An coordinate called coordinate X [left] and',
            '  An coordinate called coordinate Y. [top]',
            'An box is an record with',
            '  An coordinate called coordinate X1, [left]',
            '  An coordinate called coordinate Y1, [top]',
            '  An coordinate called coordinate X2, [right]',
            '  An coordinate called coordinate Y2, [bottom]',
            '  An spot called canto superior esquerdo at the coordinate X1, [left-top]',
            '  An spot called canto inferior direito at the coordinate X2, [right-bottom]',
            '  An spot called canto esquerdo superior at the coordinate X1, [top-left]',
            '  An spot called canto direito inferior at the coordinate X2. [bottom-right]',
            'An box arredondada is an box with',
            '  An coordinate called coordinate X1,',
            '  An coordinate called coordinate Y1,',
            '  An coordinate called coordinate X2,',
            '  An coordinate called coordinate Y2,',
            '  An spot called canto superior esquerdo at the coordinate X1,',
            '  An spot called canto inferior direito at the coordinate X2, and',
            '  An raio.',
            'An raio is an twip.',
            'An fraction is an number.',
            'An percentual is an number.',
            'An color is an record.',
            'An hRgn is an pointer.',
            'An pointer is an record.',
            'To mude an box arredondada using an raio:',
            '  Intel $0.',
            'To decide if an spot is in an box arredondada:',
            '  Intel $0.',
            'To decide if an spot is over an box arredondada:',
            '  Intel $0.',
            'To crie an hRgn using an box arredondada:',
            '  Intel $0.',
            'To pinte an box arredondada:',
            '  Intel $0.',
            'To pinte an box arredondada with an color:',
            '  Intel $0.',
            'To crie an hRgn using an box arredondada:',
            '  Intel $0.',
            'To cubra internamente an box arredondada:',
            '  Intel $0.',
            'To cubra somente dentro of an box arredondada:',
            '  Intel $0.',
            'To cubra somente fora of an box arredondada:',
            '  Intel $0.',
            'To cubra externamente an box arredondada:',
            '  Intel $0.',
            'To redimensione proporcionalmente an box arredondada using an fraction:',
            '  Intel $0.',
            'To redimensione proporcionalmente an box arredondada para an percentual:',
            '  Intel $0.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0].message, /Identifier "crie" \(routine\) já declarado neste diretório\./u);
        assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Error);
    });
    test('Diagnoses local variables that reuse routine parameter names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To foo an byte:',
            '  Adicione 1 para the byte.',
            '  Bar an byte.',
            'To bar an byte:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const duplicateDiagnostic = vscode.languages.getDiagnostics(docUri).find(diagnostic => diagnostic.message.includes('already declared in this routine'));
        assert.ok(duplicateDiagnostic);
        assert.deepEqual(duplicateDiagnostic.range, new vscode.Range(new vscode.Position(2, 9), new vscode.Position(2, 13)));
    });
    test('Resolves type definitions within local-variable routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'To foo:',
            '  bar an character.',
            'To bar an byte:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const callOffset = text.indexOf('bar an character') + 1;
        const callDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(callDefinition);
        assert.equal(callDefinition.length, 1);
        assert.equal(callDefinition[0].range.start.line, 3);
        const typeOffset = text.indexOf('character', text.indexOf('bar an')) + 2;
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(typeOffset));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 0);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Does not resolve routine calls when an existing argument has an incompatible type', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An string is an record.',
            'The message is an string.',
            'To run:',
            '  call the message.',
            'To call an number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('call the message') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.deepEqual(definition, []);
    });
    test('Passes unit-scale numeric locals to scalar routine parameters', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An string is an record.',
            'An trecho is an string.',
            'An count is an number.',
            'To do something with an trecho:',
            '  Put 0 para an number called char amount NULL restantes.',
            '  Remova the caracteres finais from the trecho using the char amount NULL restantes.',
            'To remove the caracteres finais from an string using an count;',
            'To remove the bytes finais from an string using an count: exit.',
            'To put an number para an other number: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Passes numeric values to derived scalar routine parameters', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To do something with an number and an box:',
            '  Mova the box using the number and 0.',
            'To mova an box using some x-twips and some y-twips: exit.',
            'Some x-twips are some twips.',
            'Some y-twips are some twips.',
            'An twip is an number.',
            'An number is an record.',
            'An box is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Mova the box') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Local variables shadow global variables with the same name', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An string is an record.',
            'The name is an number.',
            'To run:',
            '  Put "João" para an string called name.',
            '  consuma the name.',
            'To put an string para an other string:',
            '  Exit.',
            'To consuma an string:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const callOffset = text.indexOf('consuma the name') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 8);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Diagnoses missing routines and unresolved variables passed to routine parameters', async () => {
        await (0, helper_1.activate)(docUri);
        const updateContent = async (lines) => {
            const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
            await (0, helper_1.setTestContent)(lines.join('\n'));
            await diagnosticsUpdated;
            return vscode.languages.getDiagnostics(docUri);
        };
        const missingRoutineDiagnostics = await updateContent([
            'An string is an record.',
            'To bar:',
            '  Baz the string.',
            '  Exit.'
        ]);
        assert.equal(missingRoutineDiagnostics.filter(diagnostic => diagnostic.message.includes('No compatible routine found')).length, 1);
        const missingVariableDiagnostics = await updateContent([
            'An string is an record.',
            'To bar:',
            '  Baz the string.',
            '  Exit.',
            'To baz an string:',
            '  Exit.'
        ]);
        assert.equal(missingVariableDiagnostics.filter(diagnostic => diagnostic.message.includes('Unknown variable "string"')).length, 1);
        assert.equal(missingVariableDiagnostics.filter(diagnostic => diagnostic.message.includes('No compatible routine found')).length, 0);
        const globalVariableDiagnostics = await updateContent([
            'An string is an record.',
            'The string is an string equal to "test".',
            'To bar:',
            '  Baz the string.',
            '  Exit.',
            'To baz an string:',
            '  Exit.'
        ]);
        assert.deepEqual(globalVariableDiagnostics, []);
        const localVariableDiagnostics = await updateContent([
            'An string is an record.',
            'To bar:',
            '  Baz an string.',
            '  Exit.',
            'To baz an string:',
            '  Exit.'
        ]);
        assert.deepEqual(localVariableDiagnostics, []);
        const wrongArityDiagnostics = await updateContent([
            'An string is an record.',
            'To foo:',
            '  Baz an string.',
            '  Exit.',
            'To baz:',
            '  Exit.'
        ]);
        const wrongArityError = wrongArityDiagnostics.find(diagnostic => diagnostic.message.includes('No compatible routine found for "Baz an string"'));
        assert.ok(wrongArityError);
    });
    test('Accepts scalar literals when routine parameters use plural type names', async () => {
        await (0, helper_1.activate)(docUri);
        const updateContent = async (lines) => {
            const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
            await (0, helper_1.setTestContent)(lines.join('\n'));
            await diagnosticsUpdated;
            return vscode.languages.getDiagnostics(docUri);
        };
        const pluralParameterDiagnostics = await updateContent([
            'An number is an record.',
            'An quadrado is an number.',
            'An palavra of ordem is an number.',
            'To run:',
            '  Pinte 5 quadrados.',
            '  Pinte 1/2 palavras of ordem.',
            'To pinte some quadrados:',
            '  Exit.',
            'To pinte some palavras of ordem:',
            '  Exit.'
        ]);
        assert.deepEqual(pluralParameterDiagnostics, []);
        const singularParameterDiagnostics = await updateContent([
            'An number is an record.',
            'An quadrado is an number.',
            'To run:',
            '  Pinte 5 quadrados.',
            'To pinte an quadrado:',
            '  Exit.'
        ]);
        assert.equal(singularParameterDiagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Pinte 5 quadrados".').length, 1);
    });
    test('Resolves scalar routine calls by the grammatical number of their arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An quadrado is an number.',
            'To do something:',
            '  Pinte an quadrado.',
            '  Pinte the quadrado.',
            '  Pinte some quadrados.',
            '  Pinte 1 quadrado.',
            '  Pinte 1/2 quadrado.',
            '  Pinte 3 quadrados.',
            '  Pinte 3+1/2 quadrados.',
            'To pinte an quadrado:',
            '  Exit.',
            'To pinte some quadrados:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        for (const testCase of [
            { call: 'Pinte an quadrado', expectedLine: 10 },
            { call: 'Pinte the quadrado', expectedLine: 10 },
            { call: 'Pinte some quadrados', expectedLine: 12 },
            { call: 'Pinte 1 quadrado', expectedLine: 12 },
            { call: 'Pinte 1/2 quadrado', expectedLine: 12 },
            { call: 'Pinte 3 quadrados', expectedLine: 12 },
            { call: 'Pinte 3+1/2 quadrados', expectedLine: 12 }
        ]) {
            const callOffset = text.indexOf(testCase.call) + 1;
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
            assert.ok(definition, testCase.call);
            assert.equal(definition.length, 1, testCase.call);
            assert.equal(definition[0].range.start.line, testCase.expectedLine, testCase.call);
        }
    });
    test('Accepts singular scalar type names after integer and fraction literals', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To do something:',
            '  Pinte 1 quadrado.',
            '  Pinte 1 quadrados.',
            '  Pinte 2 quadrados.',
            '  Pinte 1/2 quadrado.',
            '  Pinte 1/2 quadrados.',
            '  Pinte 2+1/2 quadrados.',
            '  Pinte 1 quadrado in the diagonal.',
            '  Pinte 2 quadrados in the diagonal.',
            '  Pinte 1/2 quadrado in the diagonal.',
            '  Pinte 2+1/2 quadrados in the diagonal.',
            'To pinte some quadrados: exit.',
            'To pinte some quadrados in the diagonal: exit.',
            'To pinte some twips: exit.',
            'An quadrado are 1440 unidades numéricas.',
            'An unit numérica is an number.',
            'An twip is an number.',
            'An number is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Splits scalar literal arguments after the structure argument', async () => {
        await (0, helper_1.activate)(docUri);
        const updateContent = async (lines) => {
            const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
            await (0, helper_1.setTestContent)(lines.join('\n'));
            await diagnosticsUpdated;
            return vscode.languages.getDiagnostics(docUri);
        };
        const lines = [
            'An pixel are 15 twips.',
            'An twip is an number.',
            'An number is an record.',
            'An folha is an box.',
            'An box is an record.',
            'To do something with an folha:',
            '  Faça the folha 1056 pixels for 816 pixels.',
            'To faça an box some twips for some outros twips: exit.'
        ];
        assert.deepEqual(await updateContent(lines), []);
        let document = await vscode.workspace.openTextDocument(docUri);
        let text = document.getText();
        const callOffset = text.indexOf('Faça the folha') + 1;
        let definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 7);
        const scalarTypeOffset = text.indexOf('pixels', text.indexOf('Faça the folha')) + 1;
        definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(scalarTypeOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 0);
        const invalidCall = '  Faça the folha 1056 pixels for with 816 pixels.';
        const invalidDiagnostics = await updateContent(lines.map(line => line.includes('Faça the folha') ? invalidCall : line));
        assert.equal(invalidDiagnostics.filter(diagnostic => diagnostic.message ===
            `No compatible routine found for "${invalidCall.trim().replace(/\.$/u, '')}".`).length, 1);
        document = await vscode.workspace.openTextDocument(docUri);
        text = document.getText();
        const variableOffset = text.indexOf('folha', text.indexOf(invalidCall)) + 1;
        definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(variableOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 5);
        const invalidScalarTypeOffset = text.indexOf('pixels', text.indexOf(invalidCall)) + 1;
        definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(invalidScalarTypeOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 0);
        const articleCall = '  Faça the folha with some 1056 pixels for some 816 pixels.';
        const articleDiagnostics = await updateContent(lines.map(line => {
            if (line.includes('Faça the folha')) {
                return articleCall;
            }
            if (line.includes('faça an box some twips')) {
                return 'To faça an box with some twips for some outros twips: exit.';
            }
            return line;
        }));
        assert.equal(articleDiagnostics.filter(diagnostic => diagnostic.message ===
            `No compatible routine found for "${articleCall.trim().replace(/\.$/u, '')}".`).length, 1);
    });
    test('Resolves local and type arguments followed by contracted definite-article arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const lines = [
            'An twip is an number.',
            'An number is an record.',
            'An box is an record.',
            'To falhe:',
            '  Faça an box called new box some twips for some outros twips.',
            '  Faça the new box some twips for some outros twips.',
            '  Faça an outra box some twips for some outros twips.',
            '  Faça the outra box 136 twips for 136 twips.',
            'To faça an box some twips for some outros twips: exit.'
        ];
        await (0, helper_1.setTestContent)(lines.join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Faça an box') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 8);
        const newBoxOffset = document.getText().indexOf('Faça the new box') + 'Faça the '.length + 1;
        const newBoxDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(newBoxOffset));
        assert.ok(newBoxDefinition);
        assert.equal(newBoxDefinition.length, 1);
        assert.equal(newBoxDefinition[0].range.start.line, 4);
        const otherBoxOffset = document.getText().indexOf('Faça the outra box') + 'Faça the '.length + 1;
        const otherBoxDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(otherBoxOffset));
        assert.ok(otherBoxDefinition);
        assert.equal(otherBoxDefinition.length, 1);
        assert.equal(otherBoxDefinition[0].range.start.line, 6);
    });
    test('Resolves the type cast followed by the contracted preposition phrase', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An folha is an record.',
            'An página is an record.',
            'To inicie an folha:',
            '  Inicie the folha as an página in the modo retrato.',
            'To inicie an página in the modo retrato: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Inicie the folha') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 4);
        const typeOffset = document.getText().indexOf('página', document.getText().indexOf('as')) + 1;
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(typeOffset));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 1);
    });
    test('Resolves routine arguments separated by the multiword parameter phrase', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To inicie an folha and an título of index remissivo:',
            '  Inicie the folha in the modo retrato using the título of index remissivo.',
            'To inicie an folha in the modo retrato using an título of index remissivo:',
            '  exit.',
            'An folha is an record.',
            'An título of index remissivo is an string.',
            'An string is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Inicie the folha') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Resolves contracted routine arguments with slash-containing global names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To do something with an number and an múltiplo imediato:',
            '  Arredonde the number using the múltiplo imediato dessa quantidade of twips/pixel.',
            'Para que se round an number using an múltiplo imediato of an other number: exit.',
            'An múltiplo imediato is an number.',
            'The quantidade of twips/pixel is some twips.',
            'An twip is an number.',
            'An number is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Arredonde') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Accepts routine literals for parameter base types and enforces their ranges', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An count is an number.',
            'An fraction is an record.',
            'An proporção is an fraction.',
            'An hex string is an record.',
            'An código hexadecimal is an hex string.',
            'An string is an record.',
            'An frase is an string.',
            'The resultado is an string equal to "exemplo".',
            'To do something:',
            '  Remova the caracteres finais from the resultado using 1.',
            '  Receive 0.',
            '  Receive 255.',
            '  Use -2147483648.',
            '  Use 2147483647.',
            '  Divida -2/5.',
            '  Divida -2+1/5.',
            '  Leia $DeAdC0dE.',
            '  Leia "Este is an exemplo of an string literal".',
            '  Receive 256.',
            '  Use 2147483648.',
            'To remove the caracteres finais from an string using an count:',
            '  Exit.',
            'To receive an byte:',
            '  Exit.',
            'To use an number:',
            '  Exit.',
            'To divida an proporção:',
            '  Exit.',
            'To read an código hexadecimal:',
            '  Exit.',
            'To read an frase:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Receive 256".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Use 2147483648".').length, 1);
        assert.equal(diagnostics.length, 2, diagnostics.map(diagnostic => diagnostic.message).join('\n'));
    });
    test('Resolves numeric expressions as routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An number is an record.',
            'An count is an number.',
            'The resultado is an string.',
            'The comprimento is an number.',
            'To do something:',
            '  Remova the caracteres finais from the resultado using the comprimento menos 1.',
            'To remove the caracteres finais from an string using an count:',
            '  exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves routine overloads through derived types from most to least specific', async () => {
        await (0, helper_1.activate)(docUri);
        const updateContent = async (lines) => {
            const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
            await (0, helper_1.setTestContent)(lines.join('\n'));
            await diagnosticsUpdated;
        };
        await updateContent([
            'An number is an record.',
            'An count is an number.',
            'An quantidade is an number.',
            'An contador is an count.',
            'To foo:',
            '  Baz an contador.',
            'To baz an count:',
            '  Exit.',
            'To baz an number:',
            '  Exit.'
        ]);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Baz an contador') + 1;
        const specificDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(specificDefinition);
        assert.equal(specificDefinition.length, 1);
        assert.equal(specificDefinition[0].range.start.line, 6);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        await updateContent([
            'An number is an record.',
            'An count is an number.',
            'An contador is an count.',
            'To foo:',
            '  Baz an contador.',
            'To baz an number:',
            '  Exit.'
        ]);
        const fallbackDocument = await vscode.workspace.openTextDocument(docUri);
        const fallbackOffset = fallbackDocument.getText().indexOf('Baz an contador') + 1;
        const fallbackDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, fallbackDocument.positionAt(fallbackOffset));
        assert.ok(fallbackDefinition);
        assert.equal(fallbackDefinition.length, 1);
        assert.equal(fallbackDefinition[0].range.start.line, 5);
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    // Conditions, control flow, and argument variants.
    test('Parses conditional blocks and resolves their boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To foo:',
            '  If válido,',
            '    Bar;',
            '    Exit.',
            'To decide if válido:',
            '  Say yes.',
            'To bar:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
    });
    test('Resolves equality conditions with contracted second parameters', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An substring is an string.',
            'The substring is an substring.',
            'The segmento is an substring.',
            'To do something:',
            '  If the segmento is equal to the substring,',
            '    exit.',
            'To decide if an string is equal to an other string:',
            '  say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Parses loop control instructions and keeps block variables in routine scope', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'To do something:',
            '  If válido,',
            '    Put "oi" into an string called string of test.',
            '  Bar the string of test.',
            '  Loop.',
            '    Put "olá" into an string called new string.',
            '    If válido, repeat.',
            '    Break.',
            '  Repeat.',
            '  Bar the new string.',
            'To put an string into an other string:',
            '  Exit.',
            'To bar an string:',
            '  Exit.',
            'To decide if válido:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Rejects arguments on loop control instructions and reserves their names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To loop algo:',
            '  Loop 1.',
            '  Break agora.',
            '  Repeat outra vez.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Loop" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Loop" does not accept an argument.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Break" does not accept an argument.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Repeat" does not accept an argument.').length, 1);
    });
    test('Resolves conditional boolean functions with typed arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An count is an number.',
            'To foo contendo an count:',
            '  If the count for 2,',
            '    Exit.',
            'To decide if an number is an other number:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const predicateOffset = document.getText().indexOf('for 2') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 5);
    });
    test('Resolves boolean conditions with contracted context arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To inicie an box of text:',
            '  Limpe an linha of text.',
            '  If the linha of text in the box of text não is selecionada, exit.',
            'To decide if an linha of text in an box of text is selecionada: say yes.',
            'To limpe an linha of text: exit.',
            'An linha of text is an record.',
            'An box of text is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const predicateOffset = document.getText().indexOf('is') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Resolves fields declared on the global variable in routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'The tela is an record with an box.',
            'An picture is an record.',
            'An box is an record.',
            'To do something with an picture:',
            '  Center the picture in the box desta tela (horizontally).',
            'To center an picture in an box (horizontally): exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Center the picture') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 5);
        const fieldOffset = document.getText().indexOf('box desta tela') + 2;
        const fieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(fieldDefinition);
        assert.equal(fieldDefinition.length, 1);
        assert.equal(fieldDefinition[0].range.start.line, 0);
    });
    test('Resolves estar predicates and derived types in conditional expressions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An string is an record with',
            '  An first byte and',
            '  An last byte.',
            'An substring is an string.',
            'To do something with an substring:',
            '  If the substring is in branco, exit.',
            'To decide if an string is in branco:',
            '  Intel $B801000000.',
            '  Intel $8B9D08000000.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const predicateOffset = document.getText().indexOf('is') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 9);
        const variableOffset = document.getText().indexOf('substring', document.getText().indexOf('If '));
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(variableOffset + 2));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 6);
    });
    test('Resolves boolean conditions with indefinite type arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An contador is an number.',
            'To do something with an number:',
            '  If an contador is ultrapassando the number, exit.',
            'To decide if an contador is ultrapassando an number:',
            '  say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test.skip('Resolves computed-field access after divided pela in an expression', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An twip is an number.',
            'An largura is an twip.',
            'An char amount is some twips.',
            'An string is an record.',
            'To do something with an largura and an other largura and an string:',
            '  Put the largura menos the other largura dividido pela char amount desta string para an number.',
            'To put the char amount duma string para an char amount: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves boolean conditions using the named Processe return variable', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To do something:',
            '  Processe "exemplo.dll" "funcao" returning an novo number.',
            '  If the novo number for 0, exit.',
            'To decide if an number is an other number: say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const referenceOffset = text.indexOf('the novo number for') + 3;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Reports out-of-range integer literals in boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To do something an number:',
            '  If the number for 2147483648, exit.',
            '  If the number for 2147483647, exit.',
            'To decide if an number is an other number: say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].message, 'Integer literal "2147483648" is outside the supported signed 32-bit range.');
        const document = await vscode.workspace.openTextDocument(docUri);
        assert.equal(document.getText().slice(document.offsetAt(diagnostics[0].range.start), document.offsetAt(diagnostics[0].range.end)), '2147483648');
    });
    test('Resolves integer literals against byte parameters in boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To do something with an byte:',
            '  If the byte is between 48 and 57,',
            '    Exit.',
            'To decide if an byte is between an other byte and an third byte: say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const conditionOffset = document.getText().indexOf('is between');
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(conditionOffset + 2));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Resolves boolean calls through alternate header parameter types', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An number is an record.',
            'An shape is an pointer.',
            'To do something with an shape:',
            '  If the shape is nil, exit.',
            'To decide if an pointer is an other pointer;',
            'To decide if an number is an other number:',
            '  say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves boolean predicates followed by the preposition and second parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'To test an substring and an string:',
            '  If the substring is in the string, exit.',
            'To decide if an string is in an other string:',
            '  Say yes.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An string is an record with',
            '  An first byte and',
            '  An last byte.',
            'An substring is an string.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const predicateOffset = document.getText().indexOf('is') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Ends boolean routine parameter names at ou', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To decide if an number is an other number ou menos;',
            'To decide if an number is an other number ou menor;',
            'To decide if an number is menor ou equal to an other number: say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics.filter(diagnostic => diagnostic.message.startsWith('Unknown routine parameter type ')), []);
    });
    test('Resolves boolean conditions using locals introduced by calls inside loops', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To cite an string:',
            '  Lance an substring over the string.',
            '  Loop.',
            '    If the substring is in branco, pare.',
            '  Repeat.',
            'To slap an substring over an string:',
            '  Intel $8B8508000000.',
            '  Intel $8B9D0C000000.',
            '  Intel $8B8B00000000.',
            '  Intel $898800000000.',
            '  Intel $8B8B04000000.',
            '  Intel $898804000000.',
            'To decide if an string is in branco:',
            '  Intel $B801000000.',
            '  Intel $8B9D08000000.',
            '  Intel $833B00.',
            '  Intel $0F8410000000.',
            '  Intel $8B5304.',
            '  Intel $3B13.',
            '  Intel $0F8C05000000.',
            '  Intel $B800000000.',
            'An pointer is an record.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An string is an record with',
            '  An first byte and',
            '  An last byte.',
            'An substring is an string.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No boolean function found for condition "the substring is in branco".').length, 0, diagnostics.map(diagnostic => diagnostic.message).join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const predicateOffset = text.indexOf('is') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 12);
        const variableOffset = text.indexOf('substring', text.indexOf('If '));
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(variableOffset + 2));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 27);
    });
    test.skip('Resolves appended structure fields and derived string arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'The quote sign are an byte equal to 34.',
            'An pointer is an record.',
            'An nibble string is an record.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An string is an record with',
            '  An first byte and',
            '  An last byte.',
            'An substring is an string.',
            'To cite an string:',
            '  Put as quote sign para an other string.',
            '  Lance an substring over the string.',
            '  Loop.',
            '    If the substring is in branco, pare.',
            '    Acrescente the target deste first byte deste substring para the other string.',
            '  Repeat.',
            '  Acrescente as quote sign para the other string.',
            '  Put the other string à string.',
            'To acrescente an byte para an string:',
            '  Exit.',
            'To slap an substring over an string:',
            '  Intel $8B8508000000.',
            '  Intel $8B9D0C000000.',
            '  Intel $8B8B00000000.',
            '  Intel $898800000000.',
            '  Intel $8B8B04000000.',
            '  Intel $898804000000.',
            'To acrescente an pointer to an string:',
            '  Converta the pointer to an other string.',
            '  Acrescente the other string para the string.',
            'To acrescente an string para an other string:',
            '  If the string is in branco, exit.',
            'To converta an pointer to an string:',
            '  Converta the pointer to the string as an nibble string.',
            'To converta an pointer to an nibble string:',
            '  Exit.',
            'To decide if an string is in branco:',
            '  Intel $B801000000.',
            '  Intel $8B9D08000000.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
    });
    test('Allows concatenating convertible non-string values in string routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An string is an record.',
            'An fraction is an record with',
            '  An number called numerador and',
            '  An number called denominador.',
            'An numeral mixed is an record with',
            '  An number called number inteiro and',
            '  An fraction.',
            'To do something with an numeral mixed and an string:',
            '  Acrescente the numerador deste numeral mixed seguido of "/" then the denominador deste numeral mixed para the string.',
            'To put an number para an string:',
            '  Exit.',
            'To acrescente an string para an other string:',
            '  Exit.',
            'To put an string para an other string:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const appendOffset = document.getText().indexOf('Acrescente') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(appendOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 12);
    });
    test('Ignores não in boolean conditions and rejects it in boolean headers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To foo using an number:',
            '  If the number não for positivo, exit.',
            'To decide if an number is positivo:',
            '  Say yes.',
            'To decide if an byte is algum character não-alfanumérico:',
            '  Say yes.',
            'To decide if an number não is negative:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].message, '"não" cannot be part of the boolean function header.');
        const document = await vscode.workspace.openTextDocument(docUri);
        const conditionOffset = document.getText().indexOf('positivo', document.getText().indexOf('If '));
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(conditionOffset + 2));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Resolves nada as algo in boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To do something:',
            '  If nada is selecionado, exit.',
            'To decide if algo is selecionado:',
            '  Say yes.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const conditionOffset = document.getText().indexOf('selecionado');
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(conditionOffset + 2));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Normalizes routine prepositions and contractions when resolving calls', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To foo:',
            '  Bar to the number.',
            'To bar para the number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Bar to the number') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test('Matches contracted routine prepositions to uncontracted header names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An trecho is an string.',
            'To do something with an trecho:',
            '  Delete the resíduos in the trecho.',
            'To delete the resíduos in an string: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Delete the resíduos') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 4);
    });
    test.skip('Keeps routine parameter prepositions distinct while matching their synonyms', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An contador is an number.',
            'To run:',
            '  Foo an contador.',
            '  Put 0 para an contador called other contador.',
            '  Foo para the other contador.',
            '  Foo in an contador called third contador.',
            '  Put 1 para an contador called quarto contador.',
            '  Foo with the quarto contador.',
            '  Foo using an contador called quinto contador.',
            '  Foo with an sexto contador.',
            'To foo an contador:',
            '  Exit.',
            'To foo para an contador:',
            '  Exit.',
            'To foo with an contador:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        for (const [callText, expectedLine] of [
            ['Foo an contador', 11],
            ['Foo para the other contador', 13],
            ['Foo in an contador', 13],
            ['Foo with the quarto contador', 15],
            ['Foo using an contador', 15]
        ]) {
            const offset = document.getText().indexOf(callText) + 1;
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, expectedLine);
        }
    });
    test('Resolves scalar arguments after the routine direction phrase', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An fraction is an record.',
            'An string is an record.',
            'The direita is an fraction equal to 1/4.',
            'The esquerda is an string equal to "esquerda".',
            'To run the programa: exit.',
            'To desloque an byte:',
            '  Desloque the byte para the direita 5 bits.',
            'To desloque an byte para the direita some bits: exit.',
            'An bit is an unit.',
            'An unit is an number.',
            'An number is an record.',
            'To exercite an byte:',
            '  Execute the programa.',
            '  Desloque the byte para the direita 5 bits.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const exactNameCallOffset = text.lastIndexOf('Execute the programa') + 3;
        const exactNameDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(exactNameCallOffset));
        assert.ok(exactNameDefinition);
        assert.equal(exactNameDefinition.length, 1);
        assert.equal(exactNameDefinition[0].range.start.line, 4);
        const callOffset = text.lastIndexOf('Desloque the byte') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 7);
    });
    test('Resolves scalar arguments before the trailing routine direction phrase', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To desloque an byte:',
            '  Desloque the byte 5 bits para the direita.',
            'To desloque an byte some bits para the direita: exit.',
            'An bit is an unit.',
            'An unit is an number.',
            'An number is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Desloque the byte') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 2);
    });
    test.skip('Splits routine arguments at contracted prepositions before the parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An number is an record.',
            'An byte# is an number.',
            'To do something with an string:',
            '  Put 1 para an byte#.',
            '  Insira "," para the string antes desse byte#.',
            'To insira an string para an other string antes of an byte#: exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Insira') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(callOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 6);
    });
    test('Parses routine parameter lists around trailing and interleaved direction phrases', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an record with',
            '  An byte called byte inicial and',
            '  An byte called byte final.',
            'An word of ordem inferior is an word.',
            'An word of ordem superior is an word.',
            'An number is an record with',
            '  An byte called first byte,',
            '  An byte called other byte,',
            '  An byte called third byte,',
            '  An byte called quarto byte,',
            '  An word of ordem inferior at the first byte,',
            '  An word of ordem superior at the third byte.',
            'An unit is an number.',
            'An bit is an unit.',
            'Some bits are some unidades.',
            'To desloque para the direita some bits in an byte;',
            'To desloque some bits in an byte para the direita:',
            '  Intel $8B8D0C000000.',
            'To desloque an byte some bits para the direita:',
            '  Intel $8B8D0C000000.',
            'To mova an byte para the esquerda some bits:',
            '  Intel $8B8D0C000000.',
            'To efetue the deslocamento of some bits para the esquerda in an byte:',
            '  Intel $8B8D0C000000.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const shiftRoutines = symbols.filter(symbol => symbol.name === 'desloque');
        assert.deepEqual(shiftRoutines.map(symbol => symbol.detail), ['rotina bits bits byte byte', 'rotina byte byte bits bits']);
        const directionalRoutine = symbols.find(symbol => symbol.name === 'mova');
        assert.equal(directionalRoutine?.detail, 'rotina byte byte bits bits');
        const interleavedDirectionRoutine = symbols.find(symbol => symbol.name === 'efetue the deslocamento of');
        assert.equal(interleavedDirectionRoutine?.detail, 'rotina bits bits byte byte');
    });
    test('Uses each indefinite article to start the routine parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An bipe is an byte.',
            'An number is an record.',
            'To emita an bipe using an number called bipe:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.ok(diagnostics.some(diagnostic => diagnostic.message === 'Local variable "bipe" is already declared in this routine.'));
        assert.ok(diagnostics.every(diagnostic => !diagnostic.message.startsWith('Unknown routine parameter type ')));
    });
    test('Ends the routine parameter type at any routine-name delimiter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record with 4 bytes.',
            'An word is an record with',
            '  An byte called byte inicial and',
            '  An byte called byte final.',
            'An word of ordem inferior is an word.',
            'An word of ordem superior is an word.',
            'An number is an record with',
            '  An byte called first byte,',
            '  An byte called other byte,',
            '  An byte called third byte,',
            '  An byte called quarto byte,',
            '  An word of ordem inferior at the first byte,',
            '  An word of ordem superior at the third byte.',
            'An byte amount is an record.',
            'To preencha bytes with an byte começando at an pointer for an byte amount:',
            '  Intel $8BBD0C000000.',
            '  Intel $8B3F.',
            '  Intel $8B8D10000000.',
            '  Intel $8B09.',
            '  Intel $8B8508000000.',
            '  Intel $8A00.',
            '  Intel $FC.',
            '  Intel $F3AA.',
            'To advance an byte limiting it para an other byte and an third byte:',
            '  Exit.',
            'To advance an number limiting it para an other number and an third number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routine = symbols.find(symbol => symbol.name === 'preencha bytes with');
        assert.equal(routine?.detail, 'rotina byte byte pointer pointer byte amount byte amount');
        assert.deepEqual(symbols.filter(symbol => symbol.name === 'advance').map(symbol => symbol.detail), [
            'rotina byte byte byte other byte byte third byte',
            'rotina number number number other number number third number'
        ]);
    });
    test('Keeps trailing routine-name phrases out of the final parameter type', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To round an number para cima using the power of dois:',
            '  Intel $8B8D08000000.',
            'To put an word para eax:',
            '  Intel $8B9D08000000.',
            '  Intel $0FBF03.',
            'To put an number para eax:',
            '  Intel $8B9D08000000.',
            '  Intel $8B03.',
            'To put an byte para eax:',
            '  Intel $8B9D08000000.',
            '  Intel $0FB603.',
            'An word is an record.',
            'An number is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routines = symbols.filter(symbol => ['round', 'atribua'].includes(symbol.name));
        assert.deepEqual(routines.map(symbol => symbol.detail), [
            'rotina number number',
            'rotina word word',
            'rotina number number',
            'rotina byte byte'
        ]);
    });
    test('Treats definite articles as trailing routine-header separators', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An trecho is an string.',
            'To read an trecho the partir of the STDIN:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routine = symbols.find(symbol => symbol.name === 'read');
        assert.equal(routine?.detail, 'trecho trecho');
    });
    test('Treats an indefinite article after the contraction as the new parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To inclua an byte in the final of an string:',
            '  Exit.',
            'An pointer is an record.',
            'An first byte is an pointer to an byte.',
            'An last byte is an pointer to an byte.',
            'An string is an record with',
            '  An first byte and',
            '  An last byte.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routine = symbols.find(symbol => symbol.name === 'inclua');
        assert.equal(routine?.detail, 'rotina byte byte string string');
    });
    test('Resolves direct and nested structure field accesses as routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An number is an record.',
            'An address is an record with',
            '  An string called street name,',
            '  An number called number of the casa,',
            '  An number called código postal.',
            'An person is an record with',
            '  An string called name,',
            '  An address.',
            'The client is an person.',
            'To foo:',
            '  Bar the name deste client.',
            '  Bar the street name deste address deste client.',
            'To bar an string:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const directFieldOffset = text.indexOf('name deste client') + 1;
        const directFieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(directFieldOffset));
        assert.ok(directFieldDefinition);
        assert.equal(directFieldDefinition.length, 1);
        assert.equal(directFieldDefinition[0].range.start.line, 7);
        const nestedFieldOffset = text.indexOf('street name deste address') + 2;
        const nestedFieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(nestedFieldOffset));
        assert.ok(nestedFieldDefinition);
        assert.equal(nestedFieldDefinition.length, 1);
        assert.equal(nestedFieldDefinition[0].range.start.line, 3);
    });
    test('Resolves field arguments after contractions with implicit definite articles', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An pair is an record with',
            '  An number called number X and',
            '  An number called number Y.',
            'To multiply an pair by an other pair:',
            '  Multiply the number X deste pair by the number X deste other pair.',
            '  Multiply the number Y deste pair by the number Y deste other pair.',
            'To multiply an number by an other number:',
            '  Intel $8B8508000000.',
            '  Intel $8B00.',
            '  Intel $8B9D0C000000.',
            '  Intel $F72B.',
            '  Intel $8B9D08000000.',
            '  Intel $8903.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        for (const fieldName of ['number X', 'number Y']) {
            const fieldOffset = text.indexOf(`${fieldName} deste other pair`);
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset + 2));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, fieldName === 'number X' ? 2 : 3);
        }
    });
    test('Resolves abbreviated nested fields and diagnoses ambiguous field names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An address is an record with',
            '  An street name.',
            'An street name is an record with',
            '  An string called type and',
            '  An string called name.',
            'An person is an record with',
            '  An string called name,',
            '  An address.',
            'The person is an person.',
            'To do something:',
            '  Put "Rua" para the type desta person.',
            '  Put "João" para the name desta person.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.startsWith('Ambiguous structure field access')).length, 1);
        assert.ok(diagnostics.some(diagnostic => diagnostic.message === 'Ambiguous structure field access "name".'));
        assert.equal(diagnostics.find(diagnostic => diagnostic.message === 'Ambiguous structure field access "name".')?.severity, vscode.DiagnosticSeverity.Hint);
        assert.ok(diagnostics.every(diagnostic => !diagnostic.message.startsWith('Unknown structure field access')));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const fieldOffset = text.indexOf('type desta person') + 1;
        const fieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(fieldDefinition);
        assert.equal(fieldDefinition.length, 1);
        assert.equal(fieldDefinition[0].range.start.line, 4);
    });
    test('Splits routine arguments after contractions with implicit definite articles', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An fraction is an record with',
            '  An number called numerador and',
            '  An number called denominador.',
            'The fraction is an fraction.',
            'The máximo divisor comum is an number.',
            'To do something:',
            '  Divida the numerador desta fraction by the máximo divisor comum.',
            '  Divida the denominador desta fraction by the máximo divisor comum.',
            'To divida an number by an other number:',
            '  exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves hidden fields for linked-list types and derived lists', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An thing is an pointer to an thing record.',
            'An thing record is an record with',
            '  An thing called next thing and',
            '  An thing called previous thing.',
            'An number is an record.',
            'An coordinate is an number.',
            'An spot is an record with',
            '  An coordinate called coordinate X and',
            '  An coordinate called coordinate Y.',
            'An vertex is an thing with',
            '  An coordinate X,',
            '  An coordinate Y,',
            '  An spot at the coordinate X.',
            'An polygon is an thing with some vertices.',
            'An etiqueta is an number.',
            'An fragmento is an thing with an etiqueta.',
            'To receive an vertex:',
            '  Exit.',
            'To receive an spot:',
            '  Exit.',
            'To receive an coordinate:',
            '  Exit.',
            'To receive an fragmento:',
            '  Exit.',
            'To receive an pointer:',
            '  Exit.',
            'To test with an polygon, an vertex, an fragmento:',
            '  Receive the first vertex deste polygon.',
            '  Receive the first vertex deste polygon.',
            '  Receive the último vertex deste polygon.',
            '  Receive the última vertex deste polygon.',
            '  Receive the próximo vertex deste vertex.',
            '  Receive the vertex anterior deste vertex.',
            '  Receive the vertex precedente deste vertex.',
            '  Receive the spot deste first vertex deste polygon.',
            '  Receive the coordinate X desta spot deste first vertex deste polygon.',
            '  Receive the fragmento anterior deste fragmento.',
            '  Receive the fragmento precedente deste fragmento.',
            '  Receive este polygon.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Diagnoses missing boolean conditions and nested conditional blocks', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To foo:',
            '  If nil,',
            '    If também nil,',
            '      Bar;',
            '    Exit.',
            'To bar:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No boolean function found for condition "nil".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No boolean function found for condition "também nil".').length, 0);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Conditional blocks cannot be nested.').length, 1);
    });
});
//# sourceMappingURL=definition.test.js.map