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
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri, diagnostics => diagnostics.some(diagnostic => diagnostic.message === 'Routine "verify sync" has no statements.'));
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
            '  Allocate memory for some listas.',
            '  Unassign the pointer.',
            '  Desaloque the picture.',
            '  Destrua as listas.'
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
            'called',
            'called',
            'called',
            'called'
        ]) {
            assert.match(await hoverAt(word), /nomeiam campos de estruturas/u);
        }
        for (const term of [
            'Allocate memory for an pointer',
            'Allocate memory for the picture',
            'Allocate memory for some listas'
        ]) {
            const hover = await hoverAt(term);
            assert.match(hover, /aloca memória para an parâmetro/u);
            assert.match(hover, /`pointer`, `thing` ou `listas`/u);
        }
        assert.match(await hoverAt('Unassign the pointer'), /liberam the memória previamente alocada/u);
        assert.match(await hoverAt('Desaloque the picture'), /liberam the memória previamente alocada/u);
        assert.match(await hoverAt('Destrua as listas'), /liberam the memória previamente alocada/u);
        assert.match(await hoverAt('original'), /acessa the cópia de an variável ou parâmetro/u);
    });
    test('Resolves definitions of global variables in assignment targets', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'The variável global is an byte.',
            'rotina To faça algo:',
            '  Put 1 para the variável global.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const usageOffset = text.lastIndexOf('variável global') + 4;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(usageOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(0, 2), new vscode.Position(0, 17)));
    });
    test.skip('Resolves local variable declarations and references in Go to Definition', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An contador is an byte.',
            'rotina To exemplifique:',
            '  Foo an contador.',
            '  Put 0 para an contador called segundo contador.',
            '  Foo para the segundo contador.',
            'To foo an contador:',
            '  Exit.',
            'To foo para an contador:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const declarationOffset = text.indexOf('segundo contador');
        const usageOffset = text.lastIndexOf('segundo contador');
        const definitionAt = async (offset) => vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset + 2));
        const expectedRange = new vscode.Range(document.positionAt(declarationOffset), document.positionAt(declarationOffset + 'segundo contador'.length));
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
            '  An string called nome,',
            '  An number called age,',
            '  An endereço.',
            '',
            'An endereço is an record with',
            '  An string called logradouro,',
            '  An number called number da casa.',
            '',
            'The cliente is an person.',
            '',
            'To consuma an person:',
            '  Exit.',
            '',
            'To exemplifique:',
            '  Consuma the cliente.',
            '  Put "João" para the nome deste cliente.',
            '  Put "Rua José da Silva" para the logradouro deste endereço deste cliente.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const typeDefinitionAt = async (offset) => vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(offset));
        const globalDeclarationName = text.indexOf('cliente');
        const globalTypeDefinition = await typeDefinitionAt(globalDeclarationName + 2);
        assert.ok(globalTypeDefinition);
        assert.equal(globalTypeDefinition.length, 1);
        assert.deepEqual(globalTypeDefinition[0].range, new vscode.Range(new vscode.Position(3, 4), new vscode.Position(3, 10)));
        const globalReferenceName = text.lastIndexOf('cliente');
        const globalReferenceTypeDefinition = await typeDefinitionAt(globalReferenceName + 2);
        assert.ok(globalReferenceTypeDefinition);
        assert.equal(globalReferenceTypeDefinition.length, 1);
        assert.deepEqual(globalReferenceTypeDefinition[0].range, new vscode.Range(new vscode.Position(3, 4), new vscode.Position(3, 10)));
        const routineCallVariable = text.indexOf('cliente.', text.indexOf('Consuma'));
        const routineCallTypeDefinition = await typeDefinitionAt(routineCallVariable + 2);
        assert.ok(routineCallTypeDefinition);
        assert.equal(routineCallTypeDefinition.length, 1);
        assert.deepEqual(routineCallTypeDefinition[0].range, new vscode.Range(new vscode.Position(3, 4), new vscode.Position(3, 10)));
        const fieldName = text.lastIndexOf('logradouro');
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
            'An coordenada is an record.',
            'An localização is an record.',
            '',
            'An vértice is an thing with',
            '  An coordenada called ordenada X,',
            '  An coordenada called ordenada Y,',
            '  An localização at the ordenada X.',
            '',
            'An polígono is an thing with some vértices.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const pluralNameOffset = text.lastIndexOf('vértices');
        const definitions = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(pluralNameOffset + 2));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.deepEqual(definitions[0].range, new vscode.Range(new vscode.Position(4, 3), new vscode.Position(4, 10)));
    });
    test('Provides hierarchical document symbols for declarations and fields', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri, diagnostics => diagnostics.some(diagnostic => diagnostic.message === 'Unknown base type "type inexistente".'));
        await (0, helper_1.setTestContent)([
            'An person is an record with',
            '  An number called age.',
            'The cliente is an person.',
            'To exemplifique with an person:',
            '  Exit.',
            'An sonda is an type inexistente.'
        ].join('\n'));
        await diagnosticsUpdated;
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        assert.ok(symbols);
        assert.deepEqual(symbols.map(symbol => symbol.name), [
            'person',
            'cliente',
            'exemplifique with',
            'sonda'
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
            'An carro is an record.',
            'An esportivo is an carro.',
            'An garagem is an record with an carro called veículo.',
            'The carro atual is an carro.',
            'The carro destino is an carro.',
            'To conduza an carro:',
            '  Exit.',
            'To teste:',
            '  Conduza the carro atual.',
            '  Put the carro atual para the carro destino.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const externalPath = (0, helper_1.getDocPath)('definitions/references-test.plain');
        const externalUri = vscode.Uri.file(externalPath);
        await (0, promises_1.writeFile)(externalPath, 'An conversivel is an carro.\n', 'latin1');
        try {
            const referencesAt = (offset) => vscode.commands.executeCommand('vscode.executeReferenceProvider', docUri, document.positionAt(offset), true);
            const typeOffset = text.indexOf('carro') + 1;
            const typeReferences = await referencesAt(typeOffset);
            assert.ok(typeReferences);
            assert.ok(typeReferences.length >= 5);
            assert.ok(typeReferences.some(reference => reference.uri.toString() === externalUri.toString()));
            const routineOffset = text.indexOf('conduza') + 2;
            const routineReferences = await referencesAt(routineOffset);
            assert.ok(routineReferences);
            assert.equal(routineReferences.length, 2);
            const variableOffset = text.indexOf('carro atual') + 2;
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
            'An veiculo is an record.',
            'An esportivo is an veiculo.',
            'An carro is an record with an byte called cor.',
            'The veiculo atual is an carro.',
            'The carro destino is an carro.',
            'To conduza an carro:',
            '  Exit.',
            'To teste:',
            '  Conduza the veiculo atual.',
            '  Put the veiculo atual para the carro destino.',
            '  Put 1 para the cor deste veiculo atual.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const externalPath = (0, helper_1.getDocPath)('definitions/rename-test.plain');
        const externalUri = vscode.Uri.file(externalPath);
        await (0, promises_1.writeFile)(externalPath, 'An caminhao is an veiculo.\n', 'latin1');
        try {
            const renameAt = (offset, newName) => vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', docUri, document.positionAt(offset), newName);
            const typeRename = await renameAt(text.indexOf('veiculo') + 1, 'transporte');
            assert.ok(typeRename);
            assert.equal(typeRename.get(docUri).length, 2);
            assert.equal(typeRename.get(externalUri).length, 1);
            const routineRename = await renameAt(text.indexOf('conduza') + 2, 'dirija');
            assert.ok(routineRename);
            assert.equal(routineRename.get(docUri).length, 2);
            const variableRename = await renameAt(text.indexOf('veiculo atual') + 2, 'automovel atual');
            assert.ok(variableRename);
            assert.equal(variableRename.get(docUri).length, 4);
            const fieldRename = await renameAt(text.indexOf('cor') + 1, 'pintura');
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
            'An byte novo is an byte.',
            'An character is an byte novo.'
        ].join('\n');
        await (0, helper_1.setTestContent)(source);
        const document = await vscode.workspace.openTextDocument(docUri);
        const referenceOffset = document.getText().lastIndexOf('byte novo') + 6;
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
            'An índice is an pchar.'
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
            'An índice is an pchar.'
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
            'An índice is an pchar.',
            'An pchar is an pointer to an character.'
        ].join('\n'));
        const text = document.getText();
        const pcharOffset = text.indexOf('pchar', text.indexOf('índice')) + 2;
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
            'An símbolo is an letter.'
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
            assert.deepEqual(symbols?.map(symbol => symbol.name), ['letter', 'símbolo']);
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
        assert.deepEqual(updatedSymbols?.map(symbol => symbol.name), ['character', 'símbolo']);
    });
    test('Builds type catalogs for small, medium, and large documents', async () => {
        await (0, helper_1.activate)(docUri);
        for (const size of [20, 1000, 6000]) {
            const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
            const source = Array.from({ length: size }, (_, index) => index === 0
                ? `An ${typeName(index)} is an record.`
                : `An ${typeName(index)} is an record with an ${typeName(index - 1)} called campo.`).join('\n');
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
            'An índice is an pchar.'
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
            'An unidade is an number.',
            'An dezena are 10 unidades.',
            'An centena are 10 dezenas.',
            'An milissegundo is an number.',
            'An segundo are 1000 milissegundos.',
            'An minuto are 60 segundos.',
            'An hora are 60 minutos.',
            'An dia are 24 horas.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const unitsOffset = text.indexOf('unidades') + 3;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(unitsOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].range.start.line, 1);
        const millisecondsOffset = text.indexOf('milissegundos') + 5;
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
            'An polegada is an number.',
            'An centímetro are 254/100 polegadas.',
            'An milímetro is 1/10 centímetros.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const baseOffset = text.indexOf('polegadas', text.indexOf('centímetro'));
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(baseOffset + 3));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].range.start.line, 1);
    });
    test('Pluralizes every word in compound type names except after "de"', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An casa do pato is an record.',
            'An casa da Maria are some casas dos patos.',
            'An conjunto are some casas das Marias.',
            'An escova de dente is an record.',
            'An box de texto are some escovas de dente.',
            'An ponto osmosiano is an record.',
            'Some extra pontos osmosianos are some pontos osmosianos.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { reference: 'casas dos patos', declarationLine: 0 },
            { reference: 'casas das Marias', declarationLine: 1 },
            { reference: 'escovas de dente', declarationLine: 3 },
            { reference: 'pontos osmosianos', declarationLine: 5 }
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
            'An unidade',
            'is an number.',
            'An incompleta is an number'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const completeNameOffset = text.indexOf('unidade') + 3;
        const completeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(completeNameOffset));
        assert.ok(completeDefinition);
        assert.equal(completeDefinition.length, 1);
        const incompleteNameOffset = text.indexOf('incompleta') + 3;
        const incompleteDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(incompleteNameOffset));
        assert.deepEqual(incompleteDefinition, []);
    });
    test('Parses structure fields separated by commas and conjunctions', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An octeto is an byte.',
            'An number is an record with',
            '  An octeto called primeiro byte,',
            '  An octeto called segundo byte,',
            '  An octeto called terceiro byte e',
            '  An octeto called quarto byte.',
            'An word is an record with',
            '  An byte called byte inicial e',
            '  An byte called byte final .'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const fieldTypeOffsets = [...text.matchAll(/octeto called/gu)]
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
            'An unidade is an record.',
            'An medida is an record with',
            '  An unidade called unidade base,',
            '  Some unidades called unidades adicionais e',
            '  An unidade called unidade final.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const pluralTypeOffset = text.indexOf('unidades called') + 3;
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(pluralTypeOffset));
        assert.ok(definitions);
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].range.start.line, 0);
    });
    test('Resolves computed structure fields through their assigning function', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An posição is an record.',
            'An localização is an record with An posição called posição X, An posição called posição Y.',
            'An retângulo is an record with An posição called posição X1, An posição called posição X2.',
            'The localização is an localização.',
            'Função To atribua the centro dum retângulo para an localização:',
            '  Put the posição X1 deste retângulo plus the posição X2 deste retângulo à posição X desta localização.',
            'To consuma an localização:',
            '  Exit.',
            'To faça algo with an retângulo:',
            '  Consuma the centro deste retângulo.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves computed and nested fields through the list element', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An thing is an pointer to an thing estruturada.',
            'An thing estruturada is an record with',
            '  An thing called thing posterior e',
            '  An thing called thing anterior.',
            'An number is an record.',
            'An twip is an number.',
            'An coordenada is an twip.',
            'An box is an record with',
            '  An coordenada called coordenada X e',
            '  An coordenada called coordenada Y.',
            'An localização is an record with',
            '  An coordenada called coordenada X e',
            '  An coordenada called coordenada Y.',
            'An polígono is an thing with some vértices.',
            'An vértice is an thing with',
            '  An box called box,',
            '  An coordenada called coordenada X,',
            '  An coordenada called coordenada Y,',
            '  An localização at the coordenada X.',
            'To atribua the centro duma box para an localização: retorne.',
            'To center an polígono em an box:',
            '  Put the coordenada Y deste centro desta box deste polígono para an number.',
            'To atribua an number para an segundo number: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const fieldOffset = document.getText().indexOf('box deste polígono') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 16);
    });
    test('Reports invalid computed-field owners and unresolved computed fields', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An posição is an record.',
            'An retângulo is an record.',
            'Função To atribua the centro dum byte para an posição:',
            '  Exit.',
            'Função To atribua the raio dum polígono para an posição:',
            '  Exit.',
            'Função To calcule the diâmetro dum retângulo para an posição:',
            '  Exit.',
            'To faça algo with an retângulo:',
            '  Put the diâmetro deste retângulo para an posição.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('cannot own the computed field')));
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('Unknown computed field structure type "polígono"')));
        assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes('Unknown structure field access')));
    });
    test.skip('Resolves endereçamento, magnitude, and conteúdo as type operators', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An pchar is an pointer to an character.',
            'An number is an record.',
            'An string is an record with',
            '  An character inicial,',
            '  An character final.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'The conteúdo is an string igual the "conteúdo".',
            'The magnitude is an string igual the "magnitude".',
            'The endereçamento is an string igual the "endereçamento".',
            'To faça algo with an character:',
            '  Put the endereçamento deste character para an pchar called endereço.',
            '  Put "oi" para an string.',
            '  Put the magnitude desta string para an number called tamanho.',
            'To use an number:',
            '  Exit.',
            'To use an byte:',
            '  Exit.',
            'An ppcinicial is an pointer to an character inicial.',
            'To use an ppcinicial:',
            '  Exit.',
            'To faça algo with an string:',
            '  Put the conteúdo deste character inicial desta string para an byte called valor.',
            '  Put the magnitude deste character inicial desta string para an number called tamanho do character.',
            '  Put the endereçamento deste character inicial desta string para an pchar called endereço do character.',
            '  Use the magnitude deste character inicial desta string.',
            '  Use the conteúdo deste character inicial desta string.',
            '  Use the endereçamento deste character inicial desta string.',
            '  Escreva the conteúdo junto with the endereçamento junto with the magnitude para StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves conteúdo through derived pointer aliases in boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An endereço de byte is an pointer to an byte.',
            'An endereço do character is an endereço de byte.',
            'An number is an record.',
            'The character NULL is an byte igual the 0.',
            'To faça algo with an endereço do character:',
            '  Se the conteúdo deste endereço do character for the character null, retorne.',
            'Função To determine se an byte is an segundo byte:',
            '  Diga sim.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const predicateOffset = document.getText().indexOf('for the character') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 7);
    });
    test.skip('Matches pointer fields and derived scalar arguments in routine calls', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To atribua an byte para an string:',
            '  Put 1 para an quantidade de caracteres.',
            '  Point the character inicial desta string usando the quantidade de caracteres.',
            '',
            'To point an pointer usando an quantidade de bytes: retorne.',
            '',
            'An string is an record with an character inicial e an character final.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An quantidade de caracteres is some twips.',
            'An twip is an number.',
            'An quantidade de bytes is an contagem.',
            'An contagem is an number.',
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
    test.skip('Resolves endereçamento of the contiguous byte-array field', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An character is an byte.',
            'An pointer is an record.',
            'An endereço do character is an pointer to an character.',
            'An coisa is an record with',
            '  123 bytes called dados.',
            'To faça algo with an coisa:',
            '  Put the endereçamento destes dados desta coisa para an endereço do character.',
            '  Use the endereçamento destes dados desta coisa.',
            'To use an pointer: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const fieldOffset = document.getText().lastIndexOf('dados desta coisa') + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 4);
    });
    test('Parses union fields introduced by at without absorbing the target into the field name', async () => {
        await (0, helper_1.activate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an record with',
            '  An byte called byte inicial e',
            '  An byte called byte final.',
            'An number is an record with',
            '  An byte called primeiro byte,',
            '  An byte called segundo byte,',
            '  An byte called terceiro byte,',
            '  An byte called quarto byte,',
            '  An word called word de ordem inferior at the primeiro byte,',
            '  An word called word de ordem superior at the terceiro byte,',
            '  An word called palavra baixa at the primeira word,',
            '  An word called palavra alta at the segunda word,',
            '  An word called palavras baixas at os primeiros bytes,',
            '  An word called palavras altas at os últimos bytes.',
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
            'An type de exemplo is an record with',
            '  32 bytes called bytes de teste.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Error);
        assert.equal(diagnostics[0].message, 'Only contiguous arrays of byte are supported.');
        assert.deepEqual(diagnostics[0].range, new vscode.Range(new vscode.Position(2, 4), new vscode.Position(2, 12)));
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const namedByteArray = symbols?.find(symbol => symbol.name === 'type de exemplo')
            ?.children?.find(symbol => symbol.name === 'bytes de teste');
        assert.ok(namedByteArray);
        assert.equal(namedByteArray.detail, '32 bytes');
    });
    test('Keeps named byte fields separate from neighboring byte arrays', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An record de exemplo is an record with',
            '  3 bytes,',
            '  An byte called x,',
            '  1 byte.',
            '',
            'An nova record de exemplo is an record with',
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
            '  An primeiro byte,',
            '  An segundo byte,',
            '  An terceiro byte e',
            '  An quarto byte.',
            'An box is an record with An primeiro\tocteto e An octeto called explícito.',
            'An person is an record with',
            '  An string e',
            '  An number.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const byteAliasOffset = text.indexOf('primeiro octeto') + 10;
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
            '  An campo inexistente e',
            '  An palavra de ordem inferior.'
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
            'An word de ordem inferior is an word.',
            'An word de ordem superior is an word.',
            'An number is an record with',
            '  An word called word de ordem inferior,',
            '  An word called word de ordem superior.',
            'An record de exemplo is an record with',
            '  An number,',
            '  An segundo number.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const lowerFieldName = text.indexOf('word de ordem inferior', text.indexOf('An word called'));
        for (const word of ['word', 'de', 'ordem', 'inferior']) {
            const wordOffset = text.indexOf(word, lowerFieldName);
            const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(wordOffset));
            assert.ok(definition);
            assert.equal(definition.length, 1);
            assert.equal(definition[0].range.start.line, 1);
        }
        const inferredNameStart = text.lastIndexOf('segundo number');
        for (const word of ['segundo', 'number']) {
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
            '  An marcador do pdf called marcador (referência),',
            '  An segundo number (referência) e',
            '  An number called number armazenado.'
        ].join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const markerOffset = text.indexOf('(referência)') + 3;
        const markerDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(markerOffset));
        assert.deepEqual(markerDefinition, []);
        const fieldNameOffset = text.indexOf('marcador (referência)') + 2;
        const fieldNameDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(fieldNameOffset));
        assert.ok(fieldNameDefinition);
        assert.equal(fieldNameDefinition.length, 1);
        assert.equal(fieldNameDefinition[0].range.start.line, 1);
        const inferredTypeOffset = text.indexOf('segundo number') + 2;
        const inferredTypeDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(inferredTypeOffset));
        assert.ok(inferredTypeDefinition);
        assert.equal(inferredTypeDefinition.length, 1);
        assert.equal(inferredTypeDefinition[0].range.start.line, 0);
        const referenceOnlyNameOffset = text.indexOf('(referência)', text.indexOf('segundo number')) - 2;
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
            'An cor is an record.',
            'An aba is an record.',
            'An number is an record.',
            'The cor do ambiente de trabalho is an cor.',
            'The aba atual is an aba.',
            'The number is an number.',
            'AS CORES DO AMBIENTE SÃO UMAS CORES.'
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
        await (0, helper_1.setTestContent)('The cor atual is an cor inexistente.');
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].message, 'Unknown global variable type "cor inexistente".');
    });
    test('Recognizes initialized global variables with supported literal forms', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An fração is an record.',
            'An string is an record.',
            'An byte is an record.',
            'An texto hexadecimal is an record.',
            'An sinalizador is an record.',
            'The fração simples is an fração igual the 123.',
            'The fração negativa is an fração igual the -67.',
            'The razão is an fração igual the +9/-5.',
            'The number misto is an fração igual the -2+-7/-1.',
            'The código is an texto hexadecimal igual the $BeBaC0cA.',
            'The servidor SMTP is an string igual the "localhost".',
            'The texto citado is an string igual the "Ele disse:""Olá. João""".',
            'The aspas duplas are an byte igual the 34.',
            "The letter 'É' maiúscula is an byte igual the 201.",
            "The 'É' maiúsculo is an byte igual the 201."
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Recognizes null literals in initializers, assignments, process arguments, and conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'The pointer nulo is an pointer igual the nulo.',
            'To consuma an pointer:',
            '  Exit.',
            'To faça algo with an pointer:',
            '  Put nulo ao pointer.',
            '  Consuma nulo.',
            '  Processe "lib.dll" "consume" with nulo e nula e nulos e nulas e inexistente e inexistentes e zerado e nil.',
            '  Se the pointer for inexistente, retorne.',
            'Função To determine se an pointer is an segundo pointer:',
            '  Diga sim.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Reports invalid initialized global variable literals', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An fração is an record.',
            'An string is an record.',
            'The fora de faixa is an fração igual the 2147483648.',
            'The sintaxe incorreta is an fração igual the 2-7/1.',
            'The stringcomtab is an string igual the "texto\ttab".'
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
            'The maior number is 2147483647.',
            'The number pi is 355/113.',
            'The servidor SMTP is "localhost".',
            'The aspas duplas are 34.',
            'The texto CRLF is $0D0A.',
            'The sinalizador de problemas is 0.',
            'The number negativo is -2147483648.',
            'The number misto is -2+-7/-1.'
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
            'An endereço is an record.',
            'An sinalizador is an record.',
            'An sinalizador de erros is an record.',
            'An mensagem de erro is an record.',
            'An listagem is an record.',
            'The compilador is an record with',
            '  An endereço called endereço da pasta,',
            '  An sinalizador de erros,',
            '  An mensagem de erro e',
            '  An listagem (referência).'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const inferredAliasOffset = text.indexOf('sinalizador de erros') + 13;
        const aliasDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(inferredAliasOffset));
        assert.ok(aliasDefinition);
        assert.equal(aliasDefinition.length, 1);
        assert.equal(aliasDefinition[0].range.start.line, 2);
        const explicitlyNamedTypeOffset = text.indexOf('endereço called') + 2;
        const explicitlyNamedDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(explicitlyNamedTypeOffset));
        assert.ok(explicitlyNamedDefinition);
        assert.equal(explicitlyNamedDefinition.length, 1);
        assert.equal(explicitlyNamedDefinition[0].range.start.line, 0);
        const referenceMarkerOffset = text.indexOf('(referência)') + 4;
        const referenceMarkerDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceMarkerOffset));
        assert.deepEqual(referenceMarkerDefinition, []);
    });
    test('Ignores line and block comments while preserving source navigation ranges', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record. \\ comentário with ponto.',
            'An string is an record.',
            'An word is an record with',
            '  An byte called byte [comentário. e is an type] inicial e',
            '  An number.',
            'The compilador is an record with',
            '  An number called contador [comentário with ponto.].',
            'The mensagem is an string igual the "texto [literal] \\ literal". \\ comentário final.'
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
        const commentOffset = text.indexOf('[comentário', text.indexOf('An byte called'));
        const commentDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(commentOffset + 3));
        assert.deepEqual(commentDefinition, []);
    });
    test('Reports non-printable characters in comments except line-comment terminators', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        const source = [
            'An number is an record [TAB\tCR\rLF\n]. \\ comentário de linha\r\n',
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
            'To calcule the IMC do user usando an number called peso e an segundo number retornando an number called IMC:',
            '  código normal do corpo da rotina',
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
            text.indexOf('number called peso') + 2,
            text.indexOf('segundo number') + 10,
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
            'An quantidade de caracteres is an number.',
            'An segunda quantidade de caracteres is an number.',
            'An texto hexadecimal is an record.',
            'An tabela de tradução is an texto hexadecimal.',
            'To compare an string with an segunda string usando an quantidade de caracteres e an segunda quantidade de caracteres retornando an number:',
            '  Compare the string with the segunda string usando the quantidade de caracteres e the segunda quantidade de caracteres e the tabela de caracteres minúsculos ascii retornando the number.',
            'To compare an string with an segunda string usando an quantidade de caracteres e an segunda quantidade de caracteres e an tabela de tradução retornando an number: retorne.',
            'The tabela de caracteres minúsculos ascii is an tabela de tradução igual the $0.'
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
            '  corpo da rotina sem delimitador de bloco',
            'An identificador is an byte.',
            'To Bar:',
            '  corpo da segunda rotina',
            'The variável global is an identificador.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const referenceOffset = text.lastIndexOf('identificador') + 4;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(referenceOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Reports unknown types used in routine parameters and return values', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)('To processe usando an type inexistente called entrada retornando an saída inexistente:\n  alguma instrução.');
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.includes('Unknown routine parameter type')).length, 2);
    });
    test('Reports reserved words in type and global variable identifiers', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An type usando reservado is an record.',
            'The variável retornando reservado is an type usando reservado.'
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
            'The character EM is an byte igual the 25.',
            'The letter E maiúscula is an byte igual the 69.',
            "The 'E' maiúsculo is an byte igual the 69.",
            'The e minúsculo is an byte igual the 101.',
            'The sinal de plus-ou-menos is an byte igual the 177.',
            'The little-e-acute byte is an byte igual the 233.',
            'The tecla E/e is an tecla igual the 69.'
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
            'To nome alternativo;',
            'To nome principal:'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const errors = diagnostics.filter(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error);
        assert.equal(errors.length, 2);
        assert.ok(errors.some(diagnostic => diagnostic.message === 'The character ":" cannot appear in an identifier.'));
        assert.ok(errors.some(diagnostic => diagnostic.message === 'The character ";" cannot appear in an identifier.'));
    });
    test('Resolves routine calls with arguments and prioritizes exact no-parameter names', async () => {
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
            '  Escreva este number para StdOut.',
            'To Baz the number:',
            '  Escreva 456 para StdOut.'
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
            'An cifra binária is an byte.',
            'An cifra hexadecimal is an byte.',
            'An string is an record.',
            'To receba an byte:',
            '  Exit.',
            'To receba an cifra hexadecimal:',
            '  Exit.',
            'To receba an string:',
            '  Exit.',
            'To teste with an string:',
            '  Receba the string as an cifra binária.',
            '  Receba the string like an cifra hexadecimal.',
            '  Receba the string.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const calls = [
            { reference: 'Receba the string as', expectedLine: 3 },
            { reference: 'Receba the string like', expectedLine: 5 },
            { reference: 'Receba the string.', expectedLine: 7 }
        ];
        for (const testCase of calls) {
            const offset = text.indexOf(testCase.reference, text.indexOf('teste'));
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
            'To center an box (horizontalmente):',
            '  Exit.',
            'To center an box (verticalmente):',
            '  Exit.',
            'To finalize (itere an string',
            '  decodifique):',
            '  Exit.',
            'To teste:',
            '  Center the window.',
            '  Center the window (horizontalmente).',
            '  Center the window (verticalmente).',
            '  Finalize (itere an string',
            '    decodifique).'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { reference: 'Center the window.', expectedLine: 2 },
            { reference: 'Center the window (horizontalmente)', expectedLine: 4 },
            { reference: 'Center the window (verticalmente)', expectedLine: 6 },
            { reference: 'Finalize (itere an string', expectedLine: 8 }
        ];
        for (const testCase of cases) {
            const offset = text.indexOf(testCase.reference, text.indexOf('teste'));
            const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(offset + 2));
            assert.ok(definitions);
            assert.equal(definitions.length, 1);
            assert.equal(definitions[0].range.start.line, testCase.expectedLine);
        }
    });
    test('Emits the hint when the routine body contains no statements', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)('To vazia:\n  [apenas comentário]');
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Hint);
        assert.ok(diagnostics[0].message.includes('has no statements'));
    });
    test('Diagnoses equivalent alternate headers and hints on colon-terminated aliases', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To foo an number called quantidade;',
            'To bar an number called valor;',
            'To foo an number called contagem:',
            '  alguma instrução.',
            'To baz:',
            'To qux:',
            '  alguma instrução.'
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
            'To escolha aleatoriamente an number from an segundo number para an terceiro number;',
            'To escolha aleatoriamente an number between an segundo number e an terceiro number: retorne.'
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
            'To faça algo with an bola e an mesa:',
            '  Coloque the bola sobre the mesa.',
            'To coloque an bola an mesa:',
            '  Exit.',
            'To coloque an bola at an mesa:',
            '  Exit.',
            'To coloque an bola sobre an mesa:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Coloque the bola sobre the mesa') + 2;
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
            '  Acrescente the quora para the quora deste terminal.',
            '  Se the terminal não is totalmente preenchido, retorne.',
            'To acrescente an quora para an segundo quora:',
            '  Exit.',
            'Função To determine se an terminal is totalmente preenchido:',
            '  Diga sim.'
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
    test('Requires hexadecimal literals after the Decodifique instruction', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To execute:',
            '  Decodifique $8B8508000000.',
            '  Decodifique the letter.',
            '  Decodifique 123.',
            '  Decodifique "oi".',
            '  Decodifique.',
            'To decodifique the letter:',
            '  Escreva "letter" para StdOut.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        const decodeErrors = diagnostics.filter(diagnostic => diagnostic.message === 'Expected the hexadecimal literal after "Decodifique".');
        assert.equal(decodeErrors.length, 4);
        assert.ok(decodeErrors.every(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error));
        assert.deepEqual(diagnostics.filter(diagnostic => diagnostic.message.includes('has no statements')), []);
    });
    test('Push accepts numeric literals and numeric variables only', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an byte.',
            'An word duplo is an word.',
            'An number is an byte.',
            'An contagem is an number.',
            'An string is an record.',
            'To execute usando an byte called octeto, an word duplo called palavra, an contagem called quantidade e an string called texto:',
            '  Push 123.',
            '  Push $7B.',
            '  Push the octeto.',
            '  Push the palavra.',
            '  Push the quantidade.',
            '  Push the texto.',
            '  Push the variável inexistente.',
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
            'An thing is an pointer to an thing estruturada.',
            'An thing estruturada is an record.',
            'An versículo is an thing.',
            'Some listas are an record.',
            'An picture is an thing.',
            'The picture is an picture.',
            'To faça algumas alocações:',
            '  Allocate memory for an versículo.',
            '  Allocate memory for some listas.',
            '  Allocate memory for the picture.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Uses Destrua as the built-in for list variables without overriding user routines', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An thing is an record.',
            'An catálogo is an thing.',
            'Some listas are an record.',
            'An number is an record.',
            'The referência is an catálogo.',
            'The contador is an number.',
            'To libere:',
            '  Allocate memory for some listas.',
            '  Destrua as listas.',
            '  Destrua the referência.',
            '  Destrua the contador.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Destrua the contador".').length, 1);
        assert.equal(diagnostics.length, 1);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const builtInTargetOffset = text.indexOf('Destrua the referência') + 'Destrua the '.length;
        const variableDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(builtInTargetOffset));
        assert.ok(variableDefinition);
        assert.equal(variableDefinition.length, 1);
        assert.equal(variableDefinition[0].range.start.line, 4);
    });
    test('Prefers the user-defined Destrua routine over list deallocation', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An thing is an record.',
            'An catálogo is an thing.',
            'To faça algo with an catálogo:',
            '  Destrua the catálogo.',
            'To destrua an catálogo: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const customCallOffset = document.getText().indexOf('Destrua the catálogo') + 2;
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
            'To exemplifique:',
            '  Faça algo with some coisas.',
            '  Destrua as coisas.',
            'To faça algo with some coisas: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const variableOffset = text.indexOf('Destrua as coisas') + 'Destrua as '.length + 1;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(variableOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Allows repeated implicit output type names in Processe address arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An código da cor is an record.',
            'An cor is an record.',
            'An word is an record.',
            'To converta an código da cor para an cor:',
            '  Processe "shlwapi.dll" "ColorRGBToHLS" with',
            '    The código da cor e [clrRGB]',
            '    The endereçamento duma word [*pwHue]',
            '    e The endereçamento duma segunda word [*pwLuminance]',
            '    e The endereçamento dum terceiro word. [*pwSaturation]',
            '  Use the segunda word.',
            '  Use the terceiro word.',
            'To use an word: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const variablesToCheck = [
            ['segunda word', 7],
            ['terceiro word', 8]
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
            'To adicione an nome para some alternativas:',
            '  Allocate memory for an alternativa.',
            '  Acrescente the alternativa para as alternativas.',
            'To atribua an string para an segunda string:',
            '  Exit.',
            'To acrescente an thing em some listas:',
            '  Exit.',
            'The alternativas are some alternativas.',
            'An alternativa is an thing.',
            'An pointer is an record with 4 bytes.',
            'An thing is an pointer to an thing estruturada.',
            'An thing estruturada is an record with',
            '  An thing called thing posterior e',
            '  An thing called thing anterior.',
            'Some listas are an record with',
            '  An thing called thing inicial e',
            '  An thing called thing final.',
            'An string is an record.',
            'An nome is an byte.'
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
            'An thing is an pointer to an thing estruturada.',
            'An thing estruturada is an record.',
            'Some listas are an record.',
            'An number is an record.',
            'The contagem is an number.',
            'To faça alocações:',
            '  Allocate memory for some listas.',
            '  Allocate memory for the contagem.',
            '  Allocate memory for an variável desconhecida.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Allocate memory for" only accepts variables and types based on "pointer", "thing", or "listas".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Unknown variable or type "variável desconhecida" after "Allocate memory for".').length, 1);
    });
    test('Resolves routine addresses through Direcione, Aponte, and Redirecione', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An pointer de rotina is an pointer.',
            'To demonstre os direcionamentos:',
            '  Direcione an pointer de rotina para the rotina faça alguma coisa.',
            '  Aponte an pointer de rotina para the rotina faça alguma coisa.',
            '  Redirecione an pointer de rotina para the rotina faça alguma coisa.',
            'To compativelmente faça alguma coisa:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const routineNameOffset = text.indexOf('Direcione an pointer de rotina para the rotina') +
            'Direcione an pointer de rotina para the rotina '.length + 2;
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
            'The classe da window is an WNDCLASS.',
            'An window do programa is an number.',
            'An wParam is an number.',
            'An lParam is an number.',
            'An number is an record.',
            'To inicialize the window do programa:',
            '  Redirecione the lpfnWndProc desta classe da window para the rotina gerencie as mensagens do Windows usando an window do programa e an number called mensagem e an wParam e an lParam.',
            'To compativelmente gerencie as mensagens do Windows usando an window do programa e an number called mensagem e an wParam e an lParam:',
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
            'To demonstre os direcionamentos:',
            '  Direcione an number para the rotina faça alguma coisa.',
            'To faça alguma coisa:',
            '  Exit.',
            'To redirecione:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Direcione" only accepts types based on "pointer".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Routine "faça alguma coisa" must be declared with "compativelmente" to provide its address.').length, 1);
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
            'An record de exemplo is an record with',
            '  An pointer called pointer de função.',
            'The record is an record de exemplo.',
            'To foo:',
            '  Processe the pointer de função desta record.',
            'To bar usando an number:',
            '  Processe the pointer de função desta record with 1 e the number retornando an number called resultado.',
            '  Push the resultado.',
            'To baz:',
            '  Processe the pointer de função desta record retornando an number.',
            '  Push the number.',
            'To feche the área de transferência:',
            '  Processe "user32.dll" "CloseClipboard".',
            'To emita an bipe usando an number called valor:',
            '  Processe "user32.dll" "MessageBeep" with the valor retornando an number called resultado.',
            '  Push the resultado.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const fieldOffset = text.indexOf('pointer de função desta record') + 2;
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
    test('Accepts endereçamento of the newly declared type as the Processe argument', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An status de erro is an record.',
            'The number identificador do fluxo de entrada padrão is an number igual the 0.',
            'To obtenha the modo do console:',
            '  Processe "kernel32.dll" "GetConsoleMode" with',
            '    The number identificador do fluxo de entrada padrão e',
            '    The endereçamento dum number called modo do console',
            '    Retornando an status de erro.',
            '  Put 1 para the modo do console.',
            'To obtenha the endereço de an byte:',
            '  Processe "kernel32.dll" "GetConsoleMode" with',
            '    The endereçamento dum byte called endereço de byte.',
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
            'The total global is an number igual the 0.',
            'An fração is an record with',
            '  An number called numerador e',
            '  An number called denominador.',
            'To multiplique an number por an fração:',
            '  Processe "kernel32.dll" "MulDiv" retornando the number.',
            'To atualize:',
            '  Processe "kernel32.dll" "GetTickCount" retornando the total global.',
            'To crie an number:',
            '  Exit.',
            'To use:',
            '  Crie an number called valor local.',
            '  Processe "kernel32.dll" "GetTickCount" retornando the valor local.'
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
            'To processe:',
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
            'To retorne alguma coisa:',
            '  Escreva "teste" para StdOut.'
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
            'Função To determine se válido:',
            '  Se an condição for verdadeira, diga sim.',
            'Função To determine se inválido:',
            '  Diga talvez.',
            'Função To determine se sem resposta:',
            '  Escreva "sem retorno" para StdOut.',
            'Função To determine se vazio:'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Diga" requires the boolean literal "sim" or "não".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Boolean functions should contain the valid "Diga sim" or "Diga não" statement.').length, 3);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.includes('has no statements')).length, 1);
    });
    test('Parses boolean headers with additional predicate verbs', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An endereço de byte is an pointer to an byte.',
            'An índice is an endereço de byte.',
            'An string is an record.',
            'An thing is an record.',
            'An box de texto is an thing.',
            'An pointer is an record.',
            'Função To determine se an índice ultrapassou the fim de an string:',
            '  Decodifique $0.',
            'Função To determine se an pointer existe:',
            '  Decodifique $0.',
            'Função To determine se an string termina with an segunda string:',
            '  Decodifique $0.',
            'Função To determine se an string começa with an segunda string:',
            '  Decodifique $0.',
            'Função To determine se an string começa with an byte:',
            '  Decodifique $0.',
            'Função To determine se an string termina with an byte:',
            '  Decodifique $0.',
            'Função To determine se an box de texto pode ser refeita:',
            '  Decodifique $0.',
            'Função To determine se an box de texto pode ser desfeita:',
            '  Decodifique $0.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics.filter(diagnostic => diagnostic.message === 'Routine name is required.' ||
            diagnostic.message.startsWith('Unknown routine parameter type ')), []);
    });
    test('Allows boolean functions with Decodifique instructions to manage their own return', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'Função To determine se codificado:',
            '  Decodifique $C7C001000000.',
            '  Decodifique $8B9D08000000.',
            'Função To determine se texto:',
            '  Escreva "Decodifique" para StdOut.',
            'Função To determine se comentário:',
            '  Escreva "teste" para StdOut. \\ Decodifique $C7C001000000'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Boolean functions should contain the valid "Diga sim" or "Diga não" statement.').length, 2);
    });
    test('Rejects Diga in ordinary routines and routine names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To diga sim:',
            '  Diga sim.',
            'To comum:',
            '  Diga não.'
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
            'To subdivida an number called valor e an number called quantidade:',
            '  Privatize the valor.',
            '  Privatize the quantidade.',
            '  Desloque the valor 16 bits para the direita.',
            '  Privatize the valor.',
            '  Privatize the variável inexistente.',
            '  Privatize number.',
            'To teste:',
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
            '  Escreva "teste" para StdOut.'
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
            'To faça algo with an number e an segundo number:',
            '  Put the number plus 2 menos 1 vezes the number dividido por 2 para the segundo number.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Parses unary numeric signs and fraction division in assignments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An fração is an record.',
            'To exemplifique with an number, an segundo number, an fração:',
            '  Put - the number para the segundo number.',
            '  Put + the number para the segundo number.',
            '  Put the number / the segundo number para the fração.',
            '  Put the number / 123 para the fração.',
            '  Put 456 / the segundo number para the fração.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Parses both string concatenation operators in output expressions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To faça algo:',
            '  Escreva "Olá, " junto with the nome junto with the sobrenome seguido de "!" para StdOut.',
            '  Escreva "junto with seguido de" junto with "!" para StdOut.'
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
            '  bar an number called contagem.',
            '  baz the contagem.',
            '  bar an segundo number.',
            '  baz the segundo number.',
            '  Put 123 para an number called valor de exemplo.',
            'To bar an number:',
            '  Exit.',
            'To baz an number:',
            '  Exit.',
            'To atribua an number para an segundo number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const cases = [
            { call: 'bar 42', expectedLine: 8 },
            { call: 'bar an number called contagem', expectedLine: 8 },
            { call: 'baz the contagem', expectedLine: 10 },
            { call: 'bar an segundo number', expectedLine: 8 },
            { call: 'baz the segundo number', expectedLine: 10 },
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
            'To adicione an string para some conjuntos de texto:',
            '  Crie an conjunto de texto usando the string.',
            '  Acrescente the conjunto de texto para os conjuntos de texto.',
            'To crie an conjunto de texto usando an string:',
            '  Exit.',
            'To acrescente an thing para some listas:',
            '  Exit.',
            'An thing is an record.',
            'An conjunto de texto is an thing with an string.',
            'An character is an byte.',
            'An pointer is an record with 4 bytes.',
            'An endereço de byte is an pointer to an byte.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An string is an record with',
            '  An character inicial e',
            '  An character final.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Declares multiple local variables from separate routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An word is an record with',
            '  An byte called byte inicial e',
            '  An byte called byte final.',
            'An word de ordem inferior is an word.',
            'An word de ordem superior is an word.',
            'An number is an record with',
            '  An byte called primeiro byte,',
            '  An byte called segundo byte,',
            '  An byte called terceiro byte,',
            '  An byte called quarto byte,',
            '  An word de ordem inferior at the primeiro byte,',
            '  An word de ordem superior at the terceiro byte.',
            'An string is an record.',
            'An cifra hexadecimal is an string.',
            'To converta an number para an cifra hexadecimal:',
            '  Subdivida the number em an word e an segunda word.',
            '  Converta the word para the cifra hexadecimal.',
            '  Converta the segunda word para an segunda cifra hexadecimal.',
            '  Acrescente the segunda cifra hexadecimal para the cifra hexadecimal.',
            'To subdivida an number em an word e an segunda word:',
            '  Exit.',
            'To acrescente an string para an segunda string:',
            '  Exit.',
            'To converta an word para an cifra hexadecimal:',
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
            'An coordenada is some twips.',
            'An par de números is an record.',
            'An localização is an par de números with',
            '  An coordenada called coordenada X [left] e',
            '  An coordenada called coordenada Y. [top]',
            'An box is an record with',
            '  An coordenada called coordenada X1, [left]',
            '  An coordenada called coordenada Y1, [top]',
            '  An coordenada called coordenada X2, [right]',
            '  An coordenada called coordenada Y2, [bottom]',
            '  An localização called canto superior esquerdo at the coordenada X1, [left-top]',
            '  An localização called canto inferior direito at the coordenada X2, [right-bottom]',
            '  An localização called canto esquerdo superior at the coordenada X1, [top-left]',
            '  An localização called canto direito inferior at the coordenada X2. [bottom-right]',
            'An box arredondada is an box with',
            '  An coordenada called coordenada X1,',
            '  An coordenada called coordenada Y1,',
            '  An coordenada called coordenada X2,',
            '  An coordenada called coordenada Y2,',
            '  An localização called canto superior esquerdo at the coordenada X1,',
            '  An localização called canto inferior direito at the coordenada X2, e',
            '  An raio.',
            'An raio is an twip.',
            'An fração is an number.',
            'An percentual is an number.',
            'An cor is an record.',
            'An hRgn is an pointer.',
            'An pointer is an record.',
            'To mude an box arredondada usando an raio:',
            '  Decodifique $0.',
            'Função To determine se an localização is em an box arredondada:',
            '  Decodifique $0.',
            'Função To determine se an localização is sobre an box arredondada:',
            '  Decodifique $0.',
            'To crie an hRgn usando an box arredondada:',
            '  Decodifique $0.',
            'To pinte an box arredondada:',
            '  Decodifique $0.',
            'To pinte an box arredondada with an cor:',
            '  Decodifique $0.',
            'To crie an hRgn usando an box arredondada:',
            '  Decodifique $0.',
            'To cubra internamente an box arredondada:',
            '  Decodifique $0.',
            'To cubra somente dentro de an box arredondada:',
            '  Decodifique $0.',
            'To cubra somente fora de an box arredondada:',
            '  Decodifique $0.',
            'To cubra externamente an box arredondada:',
            '  Decodifique $0.',
            'To redimensione proporcionalmente an box arredondada usando an fração:',
            '  Decodifique $0.',
            'To redimensione proporcionalmente an box arredondada para an percentual:',
            '  Decodifique $0.'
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
            'The mensagem is an string.',
            'To execute:',
            '  processe the mensagem.',
            'To processe an number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('processe the mensagem') + 2;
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
            'An contagem is an number.',
            'To faça algo with an trecho:',
            '  Put 0 para an number called quantidade de caracteres NULL restantes.',
            '  Remova os caracteres finais from the trecho usando the quantidade de caracteres NULL restantes.',
            'To remova os caracteres finais from an string usando an contagem;',
            'To remova os bytes finais from an string usando an contagem: retorne.',
            'To atribua an number para an segundo number: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Passes numeric values to derived scalar routine parameters', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To faça algo with an number e an box:',
            '  Mova the box usando the number e 0.',
            'To mova an box usando some x-twips e some y-twips: retorne.',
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
            'The nome is an number.',
            'To execute:',
            '  Put "João" para an string called nome.',
            '  consuma the nome.',
            'To atribua an string para an segunda string:',
            '  Exit.',
            'To consuma an string:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const callOffset = text.indexOf('consuma the nome') + 2;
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
            'The string is an string igual the "teste".',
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
            'An palavra de ordem is an number.',
            'To exemplifique:',
            '  Pinte 5 quadrados.',
            '  Pinte 1/2 palavras de ordem.',
            'To pinte some quadrados:',
            '  Exit.',
            'To pinte some palavras de ordem:',
            '  Exit.'
        ]);
        assert.deepEqual(pluralParameterDiagnostics, []);
        const singularParameterDiagnostics = await updateContent([
            'An number is an record.',
            'An quadrado is an number.',
            'To exemplifique:',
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
            'To faça algo:',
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
            'To faça algo:',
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
            'To pinte some quadrados: retorne.',
            'To pinte some quadrados in the diagonal: retorne.',
            'To pinte some twips: retorne.',
            'An quadrado are 1440 unidades numéricas.',
            'An unidade numérica is an number.',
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
            'To faça algo with an folha:',
            '  Faça the folha 1056 pixels por 816 pixels.',
            'To faça an box some twips por some outros twips: retorne.'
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
        const invalidCall = '  Faça the folha 1056 pixels por with 816 pixels.';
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
        const articleCall = '  Faça the folha with some 1056 pixels por some 816 pixels.';
        const articleDiagnostics = await updateContent(lines.map(line => {
            if (line.includes('Faça the folha')) {
                return articleCall;
            }
            if (line.includes('faça an box some twips')) {
                return 'To faça an box with some twips por some outros twips: retorne.';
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
            '  Faça an box called nova box some twips por some outros twips.',
            '  Faça the nova box some twips por some outros twips.',
            '  Faça an outra box some twips por some outros twips.',
            '  Faça the outra box 136 twips por 136 twips.',
            'To faça an box some twips por some outros twips: retorne.'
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
        const newBoxOffset = document.getText().indexOf('Faça the nova box') + 'Faça the '.length + 1;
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
            '  Inicie the folha as an página no modo retrato.',
            'To inicie an página no modo retrato: retorne.'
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
            'To inicie an folha e an título de índice remissivo:',
            '  Inicie the folha no modo retrato usando the título de índice remissivo.',
            'To inicie an folha no modo retrato usando an título de índice remissivo:',
            '  retorne.',
            'An folha is an record.',
            'An título de índice remissivo is an string.',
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
            'To faça algo with an number e an múltiplo imediato:',
            '  Arredonde the number usando the múltiplo imediato dessa quantidade de twips/pixel.',
            'Para que se arredonde an number usando an múltiplo imediato de an segundo number: retorne.',
            'An múltiplo imediato is an number.',
            'The quantidade de twips/pixel is some twips.',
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
            'An contagem is an number.',
            'An fração is an record.',
            'An proporção is an fração.',
            'An texto hexadecimal is an record.',
            'An código hexadecimal is an texto hexadecimal.',
            'An string is an record.',
            'An frase is an string.',
            'The resultado is an string igual the "exemplo".',
            'To faça algo:',
            '  Remova os caracteres finais from the resultado usando 1.',
            '  Receba 0.',
            '  Receba 255.',
            '  Use -2147483648.',
            '  Use 2147483647.',
            '  Divida -2/5.',
            '  Divida -2+1/5.',
            '  Leia $DeAdC0dE.',
            '  Leia "Este is an exemplo de an string literal".',
            '  Receba 256.',
            '  Use 2147483648.',
            'To remova os caracteres finais from an string usando an contagem:',
            '  Exit.',
            'To receba an byte:',
            '  Exit.',
            'To use an number:',
            '  Exit.',
            'To divida an proporção:',
            '  Exit.',
            'To leia an código hexadecimal:',
            '  Exit.',
            'To leia an frase:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Receba 256".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No compatible routine found for "Use 2147483648".').length, 1);
        assert.equal(diagnostics.length, 2, diagnostics.map(diagnostic => diagnostic.message).join('\n'));
    });
    test('Resolves numeric expressions as routine arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'An number is an record.',
            'An contagem is an number.',
            'The resultado is an string.',
            'The comprimento is an number.',
            'To faça algo:',
            '  Remova os caracteres finais from the resultado usando the comprimento menos 1.',
            'To remova os caracteres finais from an string usando an contagem:',
            '  retorne.'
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
            'An contagem is an number.',
            'An quantidade is an number.',
            'An contador is an contagem.',
            'To foo:',
            '  Baz an contador.',
            'To baz an contagem:',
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
            'An contagem is an number.',
            'An contador is an contagem.',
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
            '  Se válido,',
            '    Bar;',
            '    Exit.',
            'Função To determine se válido:',
            '  Diga sim.',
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
            'An subtexto is an string.',
            'The subtexto is an subtexto.',
            'The segmento is an subtexto.',
            'To faça algo:',
            '  Se the segmento for igual ao subtexto,',
            '    retorne.',
            'To determine se an string is igual the an segunda string:',
            '  diga sim.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Parses loop control instructions and keeps block variables in routine scope', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An string is an record.',
            'To faça algo:',
            '  Se válido,',
            '    Put "oi" para an string called string de teste.',
            '  Bar the string de teste.',
            '  Itere.',
            '    Put "olá" para an string called nova string.',
            '    Se válido, reitere.',
            '    Pare.',
            '  Reitere.',
            '  Bar the nova string.',
            'To atribua an string para an segunda string:',
            '  Exit.',
            'To bar an string:',
            '  Exit.',
            'Função To determine se válido:',
            '  Diga sim.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Rejects arguments on loop control instructions and reserves their names', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To itere algo:',
            '  Itere 1.',
            '  Pare agora.',
            '  Reitere outra vez.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Itere" is the reserved statement keyword and cannot be used in the routine name.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Itere" does not accept an argument.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Pare" does not accept an argument.').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === '"Reitere" does not accept an argument.').length, 1);
    });
    test('Resolves conditional boolean functions with typed arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'An contagem is an number.',
            'To foo contendo an contagem:',
            '  Se the contagem for 2,',
            '    Exit.',
            'Função To determine se an number is an segundo number:',
            '  Diga sim.'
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
            'To inicie an box de texto:',
            '  Limpe an linha de texto.',
            '  Se the linha de texto in the box de texto não is selecionada, retorne.',
            'Função To determine se an linha de texto em an box de texto is selecionada: diga sim.',
            'To limpe an linha de texto: retorne.',
            'An linha de texto is an record.',
            'An box de texto is an record.'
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
            'To faça algo with an picture:',
            '  Center the picture in the box desta tela (horizontalmente).',
            'To center an picture em an box (horizontalmente): retorne.'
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
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An string is an record with',
            '  An character inicial e',
            '  An character final.',
            'An subtexto is an string.',
            'To faça algo with an subtexto:',
            '  Se the subtexto is em branco, retorne.',
            'Função To determine se an string is em branco:',
            '  Decodifique $B801000000.',
            '  Decodifique $8B9D08000000.'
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
        const variableOffset = document.getText().indexOf('subtexto', document.getText().indexOf('Se '));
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
            'To faça algo with an number:',
            '  Se an contador is ultrapassando the number, retorne.',
            'To determine se an contador is ultrapassando an number:',
            '  diga sim.'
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
            'An quantidade de caracteres is some twips.',
            'An string is an record.',
            'To faça algo with an largura e an segunda largura e an string:',
            '  Put the largura menos the segunda largura dividido pela quantidade de caracteres desta string para an number.',
            'To atribua the quantidade de caracteres duma string para an quantidade de caracteres: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves boolean conditions using the named Processe return variable', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An number is an record.',
            'To faça algo:',
            '  Processe "exemplo.dll" "funcao" retornando an novo number.',
            '  Se the novo number for 0, retorne.',
            'To determine se an number is an segundo number: diga sim.'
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
            'To faça algo an number:',
            '  Se the number for 2147483648, retorne.',
            '  Se the number for 2147483647, retorne.',
            'To determine se an number is an segundo number: diga sim.'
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
            'To faça algo with an byte:',
            '  Se the byte is between 48 e 57,',
            '    Exit.',
            'To determine se an byte is between an segundo byte e an terceiro byte: diga sim.'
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
            'An figura geométrica is an pointer.',
            'To faça algo with an figura geométrica:',
            '  Se the figura geométrica for inexistente, retorne.',
            'To determine se an pointer is an segundo pointer;',
            'To determine se an number is an segundo number:',
            '  diga sim.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves boolean predicates followed by the preposition and second parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'To teste an subtexto e an string:',
            '  Se the subtexto is in the string, retorne.',
            'Função To determine se an string is em an segunda string:',
            '  Diga sim.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An string is an record with',
            '  An character inicial e',
            '  An character final.',
            'An subtexto is an string.'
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
            'To determine se an number is an segundo number ou menos;',
            'To determine se an number is an segundo number ou menor;',
            'To determine se an number is menor ou igual the an segundo number: diga sim.'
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
            '  Lance an subtexto sobre the string.',
            '  Itere.',
            '    Se the subtexto is em branco, pare.',
            '  Reitere.',
            'To lance an subtexto sobre an string:',
            '  Decodifique $8B8508000000.',
            '  Decodifique $8B9D0C000000.',
            '  Decodifique $8B8B00000000.',
            '  Decodifique $898800000000.',
            '  Decodifique $8B8B04000000.',
            '  Decodifique $898804000000.',
            'Função To determine se an string is em branco:',
            '  Decodifique $B801000000.',
            '  Decodifique $8B9D08000000.',
            '  Decodifique $833B00.',
            '  Decodifique $0F8410000000.',
            '  Decodifique $8B5304.',
            '  Decodifique $3B13.',
            '  Decodifique $0F8C05000000.',
            '  Decodifique $B800000000.',
            'An pointer is an record.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An string is an record with',
            '  An character inicial e',
            '  An character final.',
            'An subtexto is an string.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No boolean function found for condition "the subtexto is em branco".').length, 0, diagnostics.map(diagnostic => diagnostic.message).join('\n'));
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const predicateOffset = text.indexOf('is') + 2;
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(predicateOffset));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 12);
        const variableOffset = text.indexOf('subtexto', text.indexOf('Se '));
        const typeDefinition = await vscode.commands.executeCommand('vscode.executeTypeDefinitionProvider', docUri, document.positionAt(variableOffset + 2));
        assert.ok(typeDefinition);
        assert.equal(typeDefinition.length, 1);
        assert.equal(typeDefinition[0].range.start.line, 27);
    });
    test.skip('Resolves appended structure fields and derived string arguments', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'The aspas duplas are an byte igual the 34.',
            'An pointer is an record.',
            'An cifra hexadecimal is an record.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An string is an record with',
            '  An character inicial e',
            '  An character final.',
            'An subtexto is an string.',
            'To cite an string:',
            '  Put as aspas duplas para an segunda string.',
            '  Lance an subtexto sobre the string.',
            '  Itere.',
            '    Se the subtexto is em branco, pare.',
            '    Acrescente the conteúdo deste character inicial deste subtexto para the segunda string.',
            '  Reitere.',
            '  Acrescente as aspas duplas para the segunda string.',
            '  Put the segunda string à string.',
            'To acrescente an byte para an string:',
            '  Exit.',
            'To lance an subtexto sobre an string:',
            '  Decodifique $8B8508000000.',
            '  Decodifique $8B9D0C000000.',
            '  Decodifique $8B8B00000000.',
            '  Decodifique $898800000000.',
            '  Decodifique $8B8B04000000.',
            '  Decodifique $898804000000.',
            'To acrescente an pointer to an string:',
            '  Converta the pointer to an segunda string.',
            '  Acrescente the segunda string para the string.',
            'To acrescente an string para an segunda string:',
            '  Se the string is em branco, retorne.',
            'To converta an pointer to an string:',
            '  Converta the pointer to the string as an cifra hexadecimal.',
            'To converta an pointer to an cifra hexadecimal:',
            '  Exit.',
            'Função To determine se an string is em branco:',
            '  Decodifique $B801000000.',
            '  Decodifique $8B9D08000000.'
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
            'An fração is an record with',
            '  An number called numerador e',
            '  An number called denominador.',
            'An numeral misto is an record with',
            '  An number called number inteiro e',
            '  An fração.',
            'To faça algo with an numeral misto e an string:',
            '  Acrescente the numerador deste numeral misto seguido de "/" junto with the denominador deste numeral misto para the string.',
            'To atribua an number para an string:',
            '  Exit.',
            'To acrescente an string para an segunda string:',
            '  Exit.',
            'To atribua an string para an segunda string:',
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
            'To foo usando an number:',
            '  Se the number não for positivo, retorne.',
            'Função To determine se an number is positivo:',
            '  Diga sim.',
            'Função To determine se an byte is algum character não-alfanumérico:',
            '  Diga sim.',
            'Função To determine se an number não is negativo:',
            '  Diga sim.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.length, 1);
        assert.equal(diagnostics[0].message, '"não" cannot be part of the boolean function header.');
        const document = await vscode.workspace.openTextDocument(docUri);
        const conditionOffset = document.getText().indexOf('positivo', document.getText().indexOf('Se '));
        const definition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(conditionOffset + 2));
        assert.ok(definition);
        assert.equal(definition.length, 1);
        assert.equal(definition[0].range.start.line, 3);
    });
    test('Resolves nada as algo in boolean conditions', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To faça algo:',
            '  Se nada is selecionado, retorne.',
            'Função To determine se algo is selecionado:',
            '  Diga sim.'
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
            '  Bar ao number.',
            'To bar para the number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Bar ao number') + 1;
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
            'To faça algo with an trecho:',
            '  Elimine os resíduos no trecho.',
            'To elimine os resíduos em an string: retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const callOffset = document.getText().indexOf('Elimine os resíduos') + 2;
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
            'To exemplifique:',
            '  Foo an contador.',
            '  Put 0 para an contador called segundo contador.',
            '  Foo para the segundo contador.',
            '  Foo em an contador called terceiro contador.',
            '  Put 1 para an contador called quarto contador.',
            '  Foo with the quarto contador.',
            '  Foo usando an contador called quinto contador.',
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
            ['Foo para the segundo contador', 13],
            ['Foo em an contador', 13],
            ['Foo with the quarto contador', 15],
            ['Foo usando an contador', 15]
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
            'An fração is an record.',
            'An string is an record.',
            'The direita is an fração igual the 1/4.',
            'The esquerda is an string igual the "esquerda".',
            'To execute the programa: retorne.',
            'To desloque an byte:',
            '  Desloque the byte para the direita 5 bits.',
            'To desloque an byte para the direita some bits: retorne.',
            'An bit is an unidade.',
            'An unidade is an number.',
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
            'To desloque an byte some bits para the direita: retorne.',
            'An bit is an unidade.',
            'An unidade is an number.',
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
            'To faça algo with an string:',
            '  Put 1 para an byte#.',
            '  Insira "," para the string antes desse byte#.',
            'To insira an string para an segunda string antes de an byte#: retorne.'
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
            '  An byte called byte inicial e',
            '  An byte called byte final.',
            'An word de ordem inferior is an word.',
            'An word de ordem superior is an word.',
            'An number is an record with',
            '  An byte called primeiro byte,',
            '  An byte called segundo byte,',
            '  An byte called terceiro byte,',
            '  An byte called quarto byte,',
            '  An word de ordem inferior at the primeiro byte,',
            '  An word de ordem superior at the terceiro byte.',
            'An unidade is an number.',
            'An bit is an unidade.',
            'Some bits are some unidades.',
            'To desloque para the direita some bits em an byte;',
            'To desloque some bits em an byte para the direita:',
            '  Decodifique $8B8D0C000000.',
            'To desloque an byte some bits para the direita:',
            '  Decodifique $8B8D0C000000.',
            'To mova an byte para the esquerda some bits:',
            '  Decodifique $8B8D0C000000.',
            'To efetue the deslocamento de some bits para the esquerda em an byte:',
            '  Decodifique $8B8D0C000000.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const shiftRoutines = symbols.filter(symbol => symbol.name === 'desloque');
        assert.deepEqual(shiftRoutines.map(symbol => symbol.detail), ['rotina bits bits byte byte', 'rotina byte byte bits bits']);
        const directionalRoutine = symbols.find(symbol => symbol.name === 'mova');
        assert.equal(directionalRoutine?.detail, 'rotina byte byte bits bits');
        const interleavedDirectionRoutine = symbols.find(symbol => symbol.name === 'efetue the deslocamento de');
        assert.equal(interleavedDirectionRoutine?.detail, 'rotina bits bits byte byte');
    });
    test('Uses each indefinite article to start the routine parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An bipe is an byte.',
            'An number is an record.',
            'To emita an bipe usando an number called bipe:',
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
            '  An byte called byte inicial e',
            '  An byte called byte final.',
            'An word de ordem inferior is an word.',
            'An word de ordem superior is an word.',
            'An number is an record with',
            '  An byte called primeiro byte,',
            '  An byte called segundo byte,',
            '  An byte called terceiro byte,',
            '  An byte called quarto byte,',
            '  An word de ordem inferior at the primeiro byte,',
            '  An word de ordem superior at the terceiro byte.',
            'An quantidade de bytes is an record.',
            'To preencha bytes with an byte começando at an pointer por an quantidade de bytes:',
            '  Decodifique $8BBD0C000000.',
            '  Decodifique $8B3F.',
            '  Decodifique $8B8D10000000.',
            '  Decodifique $8B09.',
            '  Decodifique $8B8508000000.',
            '  Decodifique $8A00.',
            '  Decodifique $FC.',
            '  Decodifique $F3AA.',
            'To avance an byte limitando-the para an segundo byte e an terceiro byte:',
            '  Exit.',
            'To avance an number limitando-the para an segundo number e an terceiro number:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routine = symbols.find(symbol => symbol.name === 'preencha bytes with');
        assert.equal(routine?.detail, 'rotina byte byte pointer pointer quantidade de bytes quantidade de bytes');
        assert.deepEqual(symbols.filter(symbol => symbol.name === 'avance').map(symbol => symbol.detail), [
            'rotina byte byte byte segundo byte byte terceiro byte',
            'rotina number number number segundo number number terceiro number'
        ]);
    });
    test('Keeps trailing routine-name phrases out of the final parameter type', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To arredonde an number para cima usando the potência de dois:',
            '  Decodifique $8B8D08000000.',
            'To atribua an word para eax:',
            '  Decodifique $8B9D08000000.',
            '  Decodifique $0FBF03.',
            'To atribua an number para eax:',
            '  Decodifique $8B9D08000000.',
            '  Decodifique $8B03.',
            'To atribua an byte para eax:',
            '  Decodifique $8B9D08000000.',
            '  Decodifique $0FB603.',
            'An word is an record.',
            'An number is an record.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routines = symbols.filter(symbol => ['arredonde', 'atribua'].includes(symbol.name));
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
            'To leia an trecho the partir da STDIN:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.deepEqual(diagnostics, []);
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', docUri);
        const routine = symbols.find(symbol => symbol.name === 'leia');
        assert.equal(routine?.detail, 'trecho trecho');
    });
    test('Treats an indefinite article after the contraction as the new parameter', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To inclua an byte no final de an string:',
            '  Exit.',
            'An pointer is an record.',
            'An character inicial is an pointer to an byte.',
            'An character final is an pointer to an byte.',
            'An string is an record with',
            '  An character inicial e',
            '  An character final.'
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
            'An endereço is an record with',
            '  An string called logradouro,',
            '  An number called number da casa,',
            '  An number called código postal.',
            'An person is an record with',
            '  An string called nome,',
            '  An endereço.',
            'The cliente is an person.',
            'To foo:',
            '  Bar the nome deste cliente.',
            '  Bar the logradouro deste endereço deste cliente.',
            'To bar an string:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        const directFieldOffset = text.indexOf('nome deste cliente') + 1;
        const directFieldDefinition = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', docUri, document.positionAt(directFieldOffset));
        assert.ok(directFieldDefinition);
        assert.equal(directFieldDefinition.length, 1);
        assert.equal(directFieldDefinition[0].range.start.line, 7);
        const nestedFieldOffset = text.indexOf('logradouro deste endereço') + 2;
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
            'An par de números is an record with',
            '  An number called number X e',
            '  An number called number Y.',
            'To multiplique an par de números por an segundo par de números:',
            '  Multiplique the number X deste par de números pelo number X deste segundo par de números.',
            '  Multiplique the number Y deste par de números pelo number Y deste segundo par de números.',
            'To multiplique an number por an segundo number:',
            '  Decodifique $8B8508000000.',
            '  Decodifique $8B00.',
            '  Decodifique $8B9D0C000000.',
            '  Decodifique $F72B.',
            '  Decodifique $8B9D08000000.',
            '  Decodifique $8903.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
        const document = await vscode.workspace.openTextDocument(docUri);
        const text = document.getText();
        for (const fieldName of ['number X', 'number Y']) {
            const fieldOffset = text.indexOf(`${fieldName} deste segundo par de números`);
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
            'An endereço is an record with',
            '  An logradouro.',
            'An logradouro is an record with',
            '  An string called type e',
            '  An string called nome.',
            'An person is an record with',
            '  An string called nome,',
            '  An endereço.',
            'The person is an person.',
            'To faça algo:',
            '  Put "Rua" para the type desta person.',
            '  Put "João" para the nome desta person.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message.startsWith('Ambiguous structure field access')).length, 1);
        assert.ok(diagnostics.some(diagnostic => diagnostic.message === 'Ambiguous structure field access "nome".'));
        assert.equal(diagnostics.find(diagnostic => diagnostic.message === 'Ambiguous structure field access "nome".')?.severity, vscode.DiagnosticSeverity.Hint);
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
            'An fração is an record with',
            '  An number called numerador e',
            '  An number called denominador.',
            'The fração is an fração.',
            'The máximo divisor comum is an number.',
            'To faça algo:',
            '  Divida the numerador desta fração pelo máximo divisor comum.',
            '  Divida the denominador desta fração pelo máximo divisor comum.',
            'To divida an number por an segundo number:',
            '  retorne.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Resolves hidden fields for linked-list types and derived lists', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'An pointer is an record.',
            'An thing is an pointer to an thing estruturada.',
            'An thing estruturada is an record with',
            '  An thing called thing posterior e',
            '  An thing called thing anterior.',
            'An number is an record.',
            'An coordenada is an number.',
            'An localização is an record with',
            '  An coordenada called coordenada X e',
            '  An coordenada called coordenada Y.',
            'An vértice is an thing with',
            '  An coordenada X,',
            '  An coordenada Y,',
            '  An localização at the coordenada X.',
            'An polígono is an thing with some vértices.',
            'An etiqueta is an number.',
            'An fragmento is an thing with an etiqueta.',
            'To receba an vértice:',
            '  Exit.',
            'To receba an localização:',
            '  Exit.',
            'To receba an coordenada:',
            '  Exit.',
            'To receba an fragmento:',
            '  Exit.',
            'To receba an pointer:',
            '  Exit.',
            'To teste with an polígono, an vértice, an fragmento:',
            '  Receba the primeiro vértice deste polígono.',
            '  Receba the primeira vértice deste polígono.',
            '  Receba the último vértice deste polígono.',
            '  Receba the última vértice deste polígono.',
            '  Receba the próximo vértice deste vértice.',
            '  Receba the vértice anterior deste vértice.',
            '  Receba the vértice precedente deste vértice.',
            '  Receba the localização deste primeiro vértice deste polígono.',
            '  Receba the coordenada X desta localização deste primeiro vértice deste polígono.',
            '  Receba the fragmento anterior deste fragmento.',
            '  Receba the fragmento precedente deste fragmento.',
            '  Receba este polígono.'
        ].join('\n'));
        await diagnosticsUpdated;
        assert.deepEqual(vscode.languages.getDiagnostics(docUri), []);
    });
    test('Diagnoses missing boolean conditions and nested conditional blocks', async () => {
        await (0, helper_1.activate)(docUri);
        const diagnosticsUpdated = (0, helper_1.waitForDiagnosticsUpdate)(docUri);
        await (0, helper_1.setTestContent)([
            'To foo:',
            '  Se inexistente,',
            '    Se também inexistente,',
            '      Bar;',
            '    Exit.',
            'To bar:',
            '  Exit.'
        ].join('\n'));
        await diagnosticsUpdated;
        const diagnostics = vscode.languages.getDiagnostics(docUri);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No boolean function found for condition "inexistente".').length, 1);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'No boolean function found for condition "também inexistente".').length, 0);
        assert.equal(diagnostics.filter(diagnostic => diagnostic.message === 'Conditional blocks cannot be nested.').length, 1);
    });
});
//# sourceMappingURL=definition.test.js.map