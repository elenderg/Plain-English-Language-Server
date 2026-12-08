const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const {
  DeclarationDependencyGraph,
  getDocumentAnalysis,
  getWorkspaceDuplicateDeclarations,
  WorkspaceAnalysisIndex
} = require('../out/analysisModel.js');
const {
  getRoutineStatementWorkItems,
  getParsedReferences,
  getParserRegionKey,
  findTypeDeclarationBaseAtOffset,
  parseTypeDeclarationRegion,
  parseTypeDeclarationSyntax,
  parseTypeDeclarations,
  resolveRoutineStatementWorkItem,
  resolveRoutineSyntaxRegions,
  resolveTypeDeclarationSyntax
} = require('../out/typeParser.js');

const directory = 'file:///project';

function createWorkspace(sources) {
  const base = sources.map(source => parseTypeDeclarations(source.text));
  const catalog = {
    declarations: base.flatMap(parsed => parsed.declarations),
    globalVariables: base.flatMap(parsed => parsed.globalVariables),
    routines: base.flatMap(parsed => parsed.routines)
  };
  const documents = sources.map(source => {
    const parsed = parseTypeDeclarations(source.text, catalog);
    const uri = `${directory}/${source.name}`;
    const document = TextDocument.create(
      uri,
      'plain',
      1,
      source.text
    );
    return {
      uri,
      directory,
      document,
      parsed,
      analysis: getDocumentAnalysis(parsed, source.text.length)
    };
  });
  return {
    documents,
    index: new WorkspaceAnalysisIndex(documents)
  };
}

test('builds a position-preserving syntax tree and shared symbol index', () => {
  const source = [
    'An caractere is an byte.',
    'An pessoa is an record with an byte called idade.',
    'The usuário is an pessoa.',
    'into que se conte using an caractere called letra:',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);

  assert.equal(analysis.root.kind, 'document');
  assert.ok(analysis.nodes.size > parsed.declarations.length);
  assert.ok(analysis.scopes.has('document'));
  for (const node of analysis.nodes.values()) {
    assert.ok(node.range.start >= 0);
    assert.ok(node.range.end <= source.length);
    if (node.parentId !== undefined) {
      const parent = analysis.nodes.get(node.parentId);
      assert.ok(parent);
      assert.ok(parent.childIds.includes(node.id));
      assert.ok(parent.range.start <= node.range.start);
      assert.ok(parent.range.end >= node.range.end);
    }
  }
  assert.equal(getDocumentAnalysis(parsed, source.length), analysis);
});

test('resolves variant record field references and reports unknown targets', () => {
  const source = [
    'An número is an byte.',
    'An fraction is an record with',
    '  An número called numerador and',
    '  An número called denominador,',
    '  An número called número de cima at the numerador and',
    '  An número called número de baixo at the denominador.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const targetOffset = source.indexOf('numerador', source.indexOf('at'));
  const reference = analysis.findReferenceAt(targetOffset, 'field');

  assert.equal(reference.name, 'numerador');
  assert.equal(reference.container, 'fraction');
  assert.equal(
    analysis.getDeclaration(reference).range.start,
    source.indexOf('numerador')
  );
  assert.ok(analysis.getDeclarationNodes(reference).length > 0);
  assert.ok(analysis.getSymbol(reference));
  assert.deepEqual(parsed.diagnostics, []);

  const misspelledSource = source.replace(
    'at the numerador',
    'at the numerado'
  );
  const misspelled = parseTypeDeclarations(misspelledSource);
  const diagnostic = misspelled.diagnostics.find(entry =>
    entry.message.startsWith('Invalid variant record:')
  );
  assert.match(diagnostic.message, /field "numerado".*structure "fraction".*Did you mean "numerador"/u);
  assert.equal(
    misspelledSource.slice(diagnostic.range.start, diagnostic.range.end),
    'numerado'
  );
});

test('does not count parentheses inside strings when finding routine headers', () => {
  const parsed = parseTypeDeclarations([
    'To inicie:',
    '  Write "(" into StdOut.',
    'To finalize:',
    '  Exit.'
  ].join('\n'));

  assert.deepEqual(
    parsed.routines.map(routine => routine.name.name),
    ['inicie', 'finalize']
  );
});

test('does not parse routine headers inside string literals', () => {
  const parsed = parseTypeDeclarations([
    'To emita mensagem:',
    '  Write "into que se determine se não: literal" into StdOut.',
    'To finalize:',
    '  Exit.'
  ].join('\n'));

  assert.deepEqual(
    parsed.routines.map(routine => routine.name.name),
    ['emita mensagem', 'finalize']
  );
  assert.equal(
    parsed.diagnostics.some(diagnostic =>
      diagnostic.message === '"não" cannot be part of a boolean function header.'
    ),
    false
  );
});

test('does not split conditional statements at semicolons inside strings', () => {
  const source = [
    'To execute:',
    '  Se a condição estiver ativa, foo "parte; restante".',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const diagnostic = parsed.diagnostics.find(item =>
    item.message.startsWith('No compatible routine found')
  );

  assert.ok(diagnostic);
  assert.equal(
    source.slice(diagnostic.range.start, diagnostic.range.end),
    'foo "parte; restante"'
  );
});

test('rejects a cross-file call with incompatible sibling scalar types', () => {
  const typeSource = [
    'An pointer is an record with 4 bytes.',
    'An caractere inicial is an pointer into an byte.',
    'An caractere final is an pointer into an byte.',
    'An string is an record with',
    '  An caractere inicial and',
    '  An caractere final.',
    'An quantidade de bytes is an contagem.',
    'An contagem is an número.',
    'An quantidade de caracteres is uns twips.',
    'An twip is an número.',
    'An número is an record.'
  ].join('\n');
  const routineSource = [
    'To put a quantidade de caracteres duma string into an quantidade de caracteres:',
    '  Exit.',
    'into que se reaponte an pointer using an quantidade de bytes:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'into que se acrescente an byte no final de an string:',
    '  Reaponte the caractere inicial desta string using a quantidade de caracteres desta string plus 1.'
  ].join('\n');
  const baseParseOptions = {
    resolveRoutineCalls: false,
    resolveRoutineParameterTypes: false
  };
  const base = [
    parseTypeDeclarations(typeSource, undefined, undefined, baseParseOptions),
    parseTypeDeclarations(routineSource, undefined, undefined, baseParseOptions)
  ];
  const catalog = {
    declarations: base.flatMap(parsed => parsed.declarations),
    globalVariables: base.flatMap(parsed => parsed.globalVariables),
    routines: base.flatMap(parsed => parsed.routines)
  };
  const parsed = parseTypeDeclarations(callerSource, catalog);
  const call = parsed.routines[0].calls[0];

  assert.equal(call.target, undefined);
  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('accepts a base-type number literal but rejects a numeric expression for a derived scalar', () => {
  const typeSource = [
    'An número is an record.',
    'An contagem is an número.',
    'An quantidade de bytes is an contagem.',
    'An ABC is an record with an número.',
    'An pointer is an record.',
    'An endereço do ABC is an pointer into an ABC.'
  ].join('\n');
  const routineSource = [
    'To associe an pointer using an quantidade de bytes:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To faça algo:',
    '  Associe an endereço do ABC called original endereço do ABC using 256.',
    '  Associe an endereço do ABC using 256 times a magnitude dum ABC.'
  ].join('\n');
  const baseParseOptions = {
    resolveRoutineCalls: false,
    resolveRoutineParameterTypes: false
  };
  const base = [
    parseTypeDeclarations(typeSource, undefined, undefined, baseParseOptions),
    parseTypeDeclarations(routineSource, undefined, undefined, baseParseOptions)
  ];
  const catalog = {
    declarations: base.flatMap(parsed => parsed.declarations),
    globalVariables: base.flatMap(parsed => parsed.globalVariables),
    routines: base.flatMap(parsed => parsed.routines)
  };
  const parsed = parseTypeDeclarations(callerSource, catalog);
  const caller = parsed.routines[0];
  const [literalCall, expressionCall] = caller.calls;

  assert.equal(literalCall.target?.name.normalizedName, 'associe');
  assert.equal(expressionCall.target, undefined);
  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('resolves pointer fields through contracted local variable owners', () => {
  const source = [
    'An número is an record.',
    'An contagem is an número.',
    'An quantidade de bytes is an contagem.',
    'An byte is an record.',
    'An pointer is an record with 4 bytes.',
    'An caractere inicial is an pointer into an byte.',
    'An caractere final is an pointer into an byte.',
    'An string is an record with',
    '  An caractere inicial and',
    '  An caractere final.',
    'An trecho is an string.',
    'To reaponte an pointer using an quantidade de bytes:',
    '  Exit.',
    'To obtenha an quantidade de bytes denominada quantidade de caracteres:',
    '  Reaponte the caractere inicial dum trecho using a quantidade de caracteres.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'obtenha'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller.calls[0].target?.name.normalizedName, 'reaponte');
  assert.equal(caller.calls[0].arguments[0].name,
    'the caractere inicial dum trecho');
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'trecho' &&
    variable.type.normalizedName === 'trecho'
  ));
  assert.ok(caller.calls[0].fieldAccesses?.some(access =>
    access.reference.name === 'caractere inicial'
  ));
});

test('preserves the full symbol catalog for large comment-free documents', () => {
  const alphabeticName = index => {
    let name = '';
    do {
      name = String.fromCharCode(97 + index % 26) + name;
      index = Math.floor(index / 26) - 1;
    } while (index >= 0);
    return name;
  };
  const count = 1200;
  const source = Array.from(
    { length: count },
    (_, index) => `An pessoa tipo${alphabeticName(index)} is an record.`
  ).join('\n');
  const parsed = parseTypeDeclarations(source);

  assert.equal(parsed.declarations.length, count);
  assert.equal(parsed.symbols.entries.length, count + 2);
  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(parsed.declarations[0].name.name, 'pessoa tipoa');
  assert.equal(
    parsed.declarations.at(-1).name.name,
    `pessoa tipo${alphabeticName(count - 1)}`
  );

  const withComment = parseTypeDeclarations(
    'An pessoa is an record. [ comentário ]\nO valor is an pessoa.'
  );
  assert.equal(withComment.declarations.length, 1);
  assert.equal(withComment.globalVariables.length, 1);
  assert.deepEqual(withComment.diagnostics, []);
});

test('records region boundaries and reuses unchanged routine checkpoints', () => {
  const source = [
    'An pessoa is an record.',
    'A pessoa is an pessoa.',
    'To primeira:',
    '  Segunda.',
    '  Exit.',
    'To segunda:',
    '  Exit.',
    'To terceira:',
    '  Exit.'
  ].join('\n');
  const previous = parseTypeDeclarations(source);
  assert.deepEqual(previous.diagnostics, []);
  assert.deepEqual(
    previous.regions.map(region => region.kind),
    ['type', 'global-variable', 'routine', 'routine', 'routine']
  );
  for (const region of previous.regions) {
    assert.ok(region.range.start <= region.range.end);
    assert.equal(
      source.slice(region.range.start, region.range.end).length,
      region.range.end - region.range.start
    );
    if (region.kind === 'routine') {
      assert.ok(region.headerRange);
      assert.ok(region.bodyRange);
      assert.equal(region.headerRange.end, region.bodyRange.start);
      assert.equal(region.range.end, region.bodyRange.end);
    }
  }

  const updatedSource = source.replace(
    'To segunda:\n  Exit.',
    'To segunda:\n  Pare.'
  );
  const metrics = {};
  const incrementallyParsed = parseTypeDeclarations(
    updatedSource,
    undefined,
    value => Object.assign(metrics, value),
    {
      reusableRoutineRegions: {
        source,
        routines: previous.routines,
        allRoutines: previous.routines
      }
    }
  );
  const fullyParsed = parseTypeDeclarations(updatedSource);

  assert.equal(metrics.reusedRoutineCount, 2);
  assert.notEqual(incrementallyParsed.routines[0], previous.routines[0]);
  assert.notEqual(incrementallyParsed.routines[1], previous.routines[1]);
  assert.notEqual(incrementallyParsed.routines[2], previous.routines[2]);
  assert.deepEqual(
    incrementallyParsed.routines[0].range,
    fullyParsed.routines[0].range
  );
  assert.equal(
    incrementallyParsed.routines[0].calls[0].target,
    incrementallyParsed.routines[1]
  );
  assert.deepEqual(incrementallyParsed.diagnostics, fullyParsed.diagnostics);
  assert.deepEqual(incrementallyParsed.regions, fullyParsed.regions);
  assert.deepEqual(
    getParsedReferences(incrementallyParsed),
    getParsedReferences(fullyParsed)
  );
  const incrementalNodes = [
    ...getDocumentAnalysis(incrementallyParsed, updatedSource.length).nodes.values()
  ].map(node => [node.kind, node.range, node.symbolId]);
  const fullNodes = [
    ...getDocumentAnalysis(fullyParsed, updatedSource.length).nodes.values()
  ].map(node => [node.kind, node.range, node.symbolId]);
  assert.deepEqual(incrementalNodes, fullNodes);

  const shiftedSource = `\n${source}`;
  const shiftedMetrics = {};
  const shifted = parseTypeDeclarations(
    shiftedSource,
    undefined,
    value => Object.assign(shiftedMetrics, value),
    {
      reusableRoutineRegions: {
        source,
        routines: previous.routines,
        allRoutines: previous.routines
      }
    }
  );
  assert.equal(shiftedMetrics.reusedRoutineCount, previous.routines.length);
  assert.deepEqual(
    shifted.regions,
    parseTypeDeclarations(shiftedSource).regions
  );
  assert.deepEqual(
    getParsedReferences(shifted),
    getParsedReferences(parseTypeDeclarations(shiftedSource))
  );
  const shiftedNodes = [
    ...getDocumentAnalysis(shifted, shiftedSource.length).nodes.values()
  ].map(node => [node.kind, node.range, node.symbolId]);
  const fullShiftedNodes = [
    ...getDocumentAnalysis(
      parseTypeDeclarations(shiftedSource),
      shiftedSource.length
    ).nodes.values()
  ].map(node => [node.kind, node.range, node.symbolId]);
  assert.deepEqual(shiftedNodes, fullShiftedNodes);

  const separatorEdit = source.replace(
    '  Exit.\nRotina into que se segunda:',
    '  Exit.\n\nRotina into que se segunda:'
  );
  const separatorMetrics = {};
  const separatorParsed = parseTypeDeclarations(
    separatorEdit,
    undefined,
    value => Object.assign(separatorMetrics, value),
    {
      reusableRoutineRegions: {
        source,
        routines: previous.routines,
        allRoutines: previous.routines
      }
    }
  );
  const fullSeparatorParsed = parseTypeDeclarations(separatorEdit);
  assert.equal(separatorMetrics.reusedRoutineCount, previous.routines.length);
  assert.deepEqual(separatorParsed.regions, fullSeparatorParsed.regions);
  assert.deepEqual(
    [...getDocumentAnalysis(separatorParsed, separatorEdit.length).nodes.values()]
      .map(node => [node.kind, node.range, node.symbolId]),
    [...getDocumentAnalysis(fullSeparatorParsed, separatorEdit.length).nodes.values()]
      .map(node => [node.kind, node.range, node.symbolId])
  );
});

test('resolves only declaration regions outside the dependency closure', () => {
  const uri = `${directory}/types.plain`;
  const source = [
    'An pessoa is an record.',
    'An cliente is an pessoa.',
    'An palavra is an byte.'
  ].join('\n');
  const previous = parseTypeDeclarations(source);
  const graph = new DeclarationDependencyGraph([{
    uri,
    directory,
    parsed: previous,
    analysis: getDocumentAnalysis(previous, source.length)
  }]);
  const pessoaRegion = graph.getRegions(uri).find(region =>
    region.region.kind === 'type' && region.region.name === 'pessoa'
  );
  const clienteRegion = graph.getRegions(uri).find(region =>
    region.region.kind === 'type' && region.region.name === 'cliente'
  );
  const palavraRegion = graph.getRegions(uri).find(region =>
    region.region.kind === 'type' && region.region.name === 'palavra'
  );
  assert.ok(pessoaRegion);
  assert.ok(clienteRegion);
  assert.ok(palavraRegion);
  const affected = graph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'pessoa' }],
    [pessoaRegion.id]
  );
  assert.ok(affected.has(pessoaRegion.id));
  assert.ok(affected.has(clienteRegion.id));
  assert.equal(affected.has(palavraRegion.id), false);

  const updatedSource = source.replace(
    'An pessoa is an record.',
    'An pessoa is an byte.'
  );
  const syntax = parseTypeDeclarationSyntax(updatedSource);
  const reusableRegionKeys = new Set(
    syntax.regions
      .filter(region => region.kind === 'type' && region.name === 'palavra')
      .map(region => getParserRegionKey(region))
  );
  const metrics = {};
  const incremental = parseTypeDeclarations(
    updatedSource,
    undefined,
    value => Object.assign(metrics, value),
    {
      reusableSemanticRegions: {
        source,
        parsed: previous,
        regionKeys: reusableRegionKeys
      }
    }
  );
  const complete = parseTypeDeclarations(updatedSource);
  assert.equal(metrics.reusedSemanticRegionCount, 1);
  assert.equal(metrics.declarationResolutionStrategy, 'worklist');
  assert.deepEqual(incremental.declarations, complete.declarations);
  assert.deepEqual(incremental.diagnostics, complete.diagnostics);
  assert.deepEqual(getParsedReferences(incremental), getParsedReferences(complete));
  assert.deepEqual(
    incremental.symbols.entries.map(symbol => [
      symbol.normalizedName,
      symbol.kind,
      symbol.scale,
      symbol.isScalar
    ]),
    complete.symbols.entries.map(symbol => [
      symbol.normalizedName,
      symbol.kind,
      symbol.scale,
      symbol.isScalar
    ])
  );
});

test('verifies routine worklists and falls back when a reused snapshot differs', () => {
  const source = [
    'To primeira:',
    '  Exit.'
  ].join('\n');
  const previous = parseTypeDeclarations(source);
  const defaultMetrics = {};
  parseTypeDeclarations(
    source,
    undefined,
    value => Object.assign(defaultMetrics, value)
  );
  assert.equal(defaultMetrics.routineResolutionStrategy, 'complete');
  const noReuseMetrics = {};
  const noReuse = parseTypeDeclarations(
    source,
    undefined,
    value => Object.assign(noReuseMetrics, value),
    {
      incrementalRoutineResolution: true,
      verifyIncrementalRoutineResolution: true,
      onIncrementalVerification: () => {
        throw new Error('Verification should be skipped when nothing is reused.');
      }
    }
  );
  assert.equal(noReuseMetrics.routineResolutionStrategy, 'complete');
  assert.equal(noReuseMetrics.routineVerificationStatus, 'not-requested');
  assert.deepEqual(noReuse.diagnostics, previous.diagnostics);
  const metrics = {};
  const verificationResults = [];
  const incrementalOptions = {
    incrementalRoutineResolution: true,
    verifyIncrementalRoutineResolution: true,
    onIncrementalVerification: matched => verificationResults.push(matched),
    reusableRoutineRegions: {
      source,
      routines: previous.routines,
      allRoutines: previous.routines
    }
  };
  const verified = parseTypeDeclarations(
    source,
    undefined,
    value => Object.assign(metrics, value),
    incrementalOptions
  );
  const complete = parseTypeDeclarations(source);

  assert.equal(metrics.routineResolutionStrategy, 'worklist');
  assert.equal(metrics.declarationResolutionStrategy, 'complete');
  assert.equal(metrics.routineVerificationStatus, 'matched');
  assert.equal(metrics.reusedRoutineCount, 1);
  assert.deepEqual(verificationResults, [true]);
  assert.deepEqual(verified.routines, complete.routines);
  assert.deepEqual(verified.diagnostics, complete.diagnostics);
  assert.deepEqual(getParsedReferences(verified), getParsedReferences(complete));

  previous.routines[0].isCompatible = !previous.routines[0].isCompatible;
  const fallbackMetrics = {};
  const fallback = parseTypeDeclarations(
    source,
    undefined,
    value => Object.assign(fallbackMetrics, value),
    incrementalOptions
  );
  assert.equal(fallbackMetrics.routineVerificationStatus, 'fallback');
  assert.deepEqual(verificationResults, [true, false]);
  assert.deepEqual(fallback.routines, complete.routines);
  assert.deepEqual(fallback.diagnostics, complete.diagnostics);
  assert.deepEqual(getParsedReferences(fallback), getParsedReferences(complete));
});

test('preserves external routine target ranges when rebasing reused routines', () => {
  const librarySource = [
    ' '.repeat(60),
    'To alvo:',
    '  Exit.'
  ].join('\n');
  const library = parseTypeDeclarations(librarySource);
  const workspaceSymbols = {
    declarations: [],
    globalVariables: [],
    routines: library.routines
  };
  const source = [
    'To edite:',
    '  Exit.',
    'To chamadora:',
    '  Alvo.',
    '  Exit.'
  ].join('\n');
  const previous = parseTypeDeclarations(source, workspaceSymbols);
  const previousTargetRange = previous.routines[1].calls[0].target.range;
  assert.ok(
    previousTargetRange.start >= previous.routines[1].range.start &&
    previousTargetRange.end <= previous.routines[1].bodyRange.end
  );
  const shiftedSource = `\n${source}`;
  const metrics = {};
  const incremental = parseTypeDeclarations(
    shiftedSource,
    workspaceSymbols,
    value => Object.assign(metrics, value),
    {
      incrementalRoutineResolution: true,
      verifyIncrementalRoutineResolution: true,
      reusableRoutineRegions: {
        source,
        routines: previous.routines,
        allRoutines: previous.routines
      }
    }
  );
  const complete = parseTypeDeclarations(shiftedSource, workspaceSymbols);

  assert.equal(metrics.routineVerificationStatus, 'matched');
  assert.equal(metrics.reusedRoutineCount, 2);
  assert.deepEqual(incremental.routines, complete.routines);
  assert.deepEqual(incremental.diagnostics, complete.diagnostics);
  assert.deepEqual(getParsedReferences(incremental), getParsedReferences(complete));
  assert.deepEqual(
    incremental.routines[1].calls[0].target.range,
    previousTargetRange
  );
});

test('rebinds cached calls to routines that are not eligible for reuse', () => {
  const source = [
    'To edite:',
    '  Exit.',
    'To alvo:',
    '  Inexistente.',
    'To chamadora:',
    '  Alvo.',
    '  Exit.'
  ].join('\n');
  const previous = parseTypeDeclarations(source);
  const reusableRoutines = previous.routines.filter(routine => {
    const region = previous.regions.find(candidate =>
      candidate.kind === 'routine' &&
      candidate.range.start === routine.range.start &&
      candidate.range.end === routine.bodyRange.end
    );
    return region?.complete;
  });
  assert.equal(reusableRoutines.length, 2);
  const shiftedSource = `\n${source}`;
  const metrics = {};
  const incremental = parseTypeDeclarations(
    shiftedSource,
    undefined,
    value => Object.assign(metrics, value),
    {
      incrementalRoutineResolution: true,
      verifyIncrementalRoutineResolution: true,
      reusableRoutineRegions: {
        source,
        routines: reusableRoutines,
        allRoutines: previous.routines
      }
    }
  );
  const complete = parseTypeDeclarations(shiftedSource);

  assert.equal(metrics.routineVerificationStatus, 'matched');
  assert.equal(metrics.reusedRoutineCount, 2);
  assert.deepEqual(incremental.routines, complete.routines);
  assert.deepEqual(incremental.diagnostics, complete.diagnostics);
  assert.deepEqual(getParsedReferences(incremental), getParsedReferences(complete));
  assert.equal(
    incremental.routines[2].calls[0].target,
    incremental.routines[1]
  );
});

test('marks only lexically and syntactically complete regions as reusable', () => {
  const source = [
    'An pessoa is an record.',
    'The valor is an pessoa.',
    'To consulte:',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  assert.equal(parsed.regions.length, 3);
  for (const region of parsed.regions) {
    assert.equal(region.complete, true);
    assert.match(region.fingerprint, new RegExp(`^${region.kind}:`));
  }

  const changedSource = source.replace(
    'An pessoa is an record.',
    'An pessoa is an byte.'
  );
  const changed = parseTypeDeclarations(changedSource);
  assert.notEqual(
    parsed.regions[0].fingerprint,
    changed.regions[0].fingerprint
  );
  assert.deepEqual(
    parsed.regions.map(region => region.fingerprint),
    parseTypeDeclarations(source).regions.map(region => region.fingerprint)
  );

  const unclosedComment = parseTypeDeclarations(
    `${source}\n[ comentário aberto`
  );
  assert.ok(unclosedComment.regions.every(region => !region.complete));

  const incompleteRoutine = parseTypeDeclarations([
    'To consulte:',
    '  Exit'
  ].join('\n'));
  assert.equal(incompleteRoutine.regions[0].complete, false);
});

test('keeps trailing predicate phrases significant in alternate routine headers', () => {
  const parsed = parseTypeDeclarations([
    'An número is an record.',
    'To arredonde an número into cima using a potência imediata de dois;',
    'To arredonde an número into cima using a próxima potência de dois;',
    'To arredonde an número into cima using a potência de dois:',
    '  Exit.'
  ].join('\n'));

  assert.equal(parsed.diagnostics.filter(diagnostic =>
    diagnostic.message.includes('semantically equivalent')
  ).length, 0);
});

test('navigates derived type names to their base type declaration', () => {
  const { documents, index } = createWorkspace([
    {
      name: 'Tipos.plain',
      text: [
        'An cor is an record.',
        'An cor bem clara is an cor.'
      ].join('\n')
    },
    {
      name: 'Rotinas.plain',
      text: [
        'To escolha aleatoriamente an cor bem clara:',
        '  Exit.'
      ].join('\n')
    }
  ]);
  const typeDocument = documents.find(document =>
    document.uri.endsWith('/Tipos.plain')
  );
  const derivedType = typeDocument.parsed.declarations.find(declaration =>
    declaration.name.normalizedName === 'cor bem clara'
  );
  const offset = derivedType.name.range.start + 2;
  const baseType = findTypeDeclarationBaseAtOffset(typeDocument.parsed, offset);
  const definition = index.getTypeDeclaration(
    directory,
    baseType.normalizedName
  );

  assert.equal(baseType.name, 'cor');
  assert.equal(definition?.uri, typeDocument.uri);
  assert.equal(definition?.reference.name, 'cor');
});

test('exposes declaration syntax before semantic resolution', () => {
  const source = [
    'An pessoa is an tipo ausente.',
    'To consulte:',
    '  Exit.'
  ].join('\n');
  const syntax = parseTypeDeclarationSyntax(source, {}, true);
  const parsed = parseTypeDeclarations(source);
  const syntaxSnapshot = JSON.stringify({
    declarations: syntax.declarations,
    globalVariables: syntax.globalVariables,
    routines: syntax.routines,
    diagnostics: syntax.diagnostics
  });
  const unresolved = resolveTypeDeclarationSyntax(source, syntax);
  const externalType = parseTypeDeclarations(
    'An tipo ausente is an record.'
  );
  const resolvedWithWorkspace = resolveTypeDeclarationSyntax(
    source,
    syntax,
    {
      declarations: externalType.declarations,
      globalVariables: [],
      routines: []
    }
  );

  assert.equal(syntax.source, source);
  assert.equal(syntax.parserSource.length, source.length);
  assert.deepEqual(syntax.diagnostics, []);
  assert.deepEqual(
    syntax.declarations.map(declaration => [
      declaration.name.normalizedName,
      declaration.range
    ]),
    parsed.declarations.map(declaration => [
      declaration.name.normalizedName,
      declaration.range
    ])
  );
  assert.deepEqual(
    syntax.routines.map(routine => [
      routine.name.normalizedName,
      routine.range,
      routine.bodyRange
    ]),
    parsed.routines.map(routine => [
      routine.name.normalizedName,
      routine.range,
      routine.bodyRange
    ])
  );
  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message === 'Unknown base type "tipo ausente".'
  ));
  assert.ok(unresolved.diagnostics.some(diagnostic =>
    diagnostic.message === 'Unknown base type "tipo ausente".'
  ));
  assert.equal(
    resolvedWithWorkspace.diagnostics.some(diagnostic =>
      diagnostic.message === 'Unknown base type "tipo ausente".'
    ),
    false
  );
  assert.equal(
    JSON.stringify({
      declarations: syntax.declarations,
      globalVariables: syntax.globalVariables,
      routines: syntax.routines,
      diagnostics: syntax.diagnostics
    }),
    syntaxSnapshot
  );
  assert.throws(
    () => resolveTypeDeclarationSyntax(`${source}\n`, syntax),
    /Syntax snapshot does not match the source document/u
  );
});

test('parses complete syntax regions from repository fixtures independently', () => {
  const fixtures = [
    path.join(__dirname, '../../client/testFixture/definition.plain'),
    path.join(__dirname, '../../client/testFixture/formatting.plain')
  ];
  let parsedRegionCount = 0;
  const profileSamples = [];

  for (const fixture of fixtures) {
    const source = readFileSync(fixture, 'utf8');
    const fullParse = parseTypeDeclarations(source);
    const syntaxSnapshot = parseTypeDeclarationSyntax(source);
    for (const region of fullParse.regions.filter(candidate =>
      candidate.syntacticallyComplete
    )) {
      const parsedRegion = parseTypeDeclarationRegion(
        source,
        region,
        metrics => profileSamples.push(metrics)
      );
      const expected = region.kind === 'type'
        ? syntaxSnapshot.declarations.find(declaration =>
          declaration.range.start === region.range.start &&
          declaration.range.end === region.range.end
        )
        : region.kind === 'global-variable'
          ? syntaxSnapshot.globalVariables.find(declaration =>
            declaration.range.start === region.range.start &&
            declaration.range.end === region.range.end
          )
          : syntaxSnapshot.routines.find(routine =>
            routine.range.start === region.range.start &&
            routine.bodyRange.end === region.range.end
          );
      assert.ok(expected, `${fixture}: region should match full parse`);
      assert.deepEqual(parsedRegion.declaration, expected);
      parsedRegionCount++;
    }

    const syntax = parseTypeDeclarationSyntax(source);
    const resolutionMetrics = {};
    const resolved = resolveTypeDeclarationSyntax(
      source,
      syntax,
      undefined,
      metrics => Object.assign(resolutionMetrics, metrics)
    );
    const semanticSnapshot = parsed => ({
      declarations: parsed.declarations,
      globalVariables: parsed.globalVariables,
      routines: parsed.routines,
      references: getParsedReferences(parsed),
      diagnostics: parsed.diagnostics
    });
    assert.deepEqual(
      semanticSnapshot(resolved),
      semanticSnapshot(fullParse),
      fixture.name
    );
    assert.ok(resolutionMetrics.totalMs >= resolutionMetrics.syntaxMs);
    assert.equal(
      resolutionMetrics.heapUsedBeforeBytes > 0,
      true
    );
    assert.equal(
      resolutionMetrics.sourceCodeUnits,
      source.length
    );
  }

  assert.ok(parsedRegionCount > 0);
  assert.equal(profileSamples.length, parsedRegionCount);
  assert.ok(profileSamples.every(sample =>
    sample.sourceCodeUnits > 0 &&
    sample.lexicalMs >= 0 &&
    sample.syntaxMs >= 0 &&
    sample.totalMs >= sample.lexicalMs + sample.syntaxMs
  ));
  const incompleteSource = 'An pessoa is an tipo ausente.';
  const semanticallyInvalid = parseTypeDeclarations(incompleteSource);
  const syntacticallyCompleteRegion = semanticallyInvalid.regions[0];
  assert.equal(syntacticallyCompleteRegion.syntacticallyComplete, true);
  assert.equal(syntacticallyCompleteRegion.complete, false);
  const parsedSemanticError = parseTypeDeclarationRegion(
    incompleteSource,
    syntacticallyCompleteRegion
  );
  assert.equal(parsedSemanticError.declaration.name.normalizedName, 'pessoa');

  const lexicallyIncompleteSource = `${incompleteSource}\n[ comentário aberto`;
  const syntacticallyIncompleteRegion =
    parseTypeDeclarations(lexicallyIncompleteSource).regions[0];
  assert.throws(
    () => parseTypeDeclarationRegion(
      lexicallyIncompleteSource,
      syntacticallyIncompleteRegion
    ),
    /Cannot parse a syntactically incomplete declaration region/u
  );
});

test('resolves selected routine regions equivalently to the full routine pass', () => {
  const fixtures = [
    {
      name: 'routine-worklist.plain',
      source: [
        'An pessoa is an record.',
        'To primeira:',
        '  Exit.',
        'To segunda:',
        '  Exit.'
      ].join('\n')
    },
    ...[
      path.join(__dirname, '../../client/testFixture/definition.plain'),
      path.join(__dirname, '../../client/testFixture/formatting.plain')
    ].map(fixture => ({
      name: fixture,
      source: readFileSync(fixture, 'utf8')
    }))
  ];
  let resolvedRoutineCount = 0;
  const profileSamples = [];

  for (const fixture of fixtures) {
    const { source } = fixture;
    const fullParse = parseTypeDeclarations(source);
    const syntax = parseTypeDeclarationSyntax(source);
    const routineRegions = syntax.regions.filter(region =>
      region.kind === 'routine' && region.syntacticallyComplete
    );
    for (const region of routineRegions) {
      const result = resolveRoutineSyntaxRegions(
        source,
        syntax,
        [region],
        undefined,
        metrics => profileSamples.push(metrics)
      );
      const expected = fullParse.routines.find(routine =>
        routine.range.start === region.range.start &&
        routine.bodyRange.end === region.range.end
      );
      assert.ok(expected, `${fixture.name}: routine region should match full parse`);
      assert.deepEqual(result.routines, [expected]);
      const expectedDiagnostics = fullParse.diagnostics.filter(diagnostic =>
        diagnostic.range.start >= region.range.start &&
        diagnostic.range.end <= region.range.end
      );
      assert.deepEqual(result.diagnostics, expectedDiagnostics);
      resolvedRoutineCount++;
    }
  }

  const batchSource = fixtures[0].source;
  const batchSyntax = parseTypeDeclarationSyntax(batchSource);
  const batchRegions = batchSyntax.regions.filter(region =>
    region.kind === 'routine' && region.syntacticallyComplete
  );
  const batchMetrics = {};
  const batch = resolveRoutineSyntaxRegions(
    batchSource,
    batchSyntax,
    batchRegions,
    undefined,
    metrics => Object.assign(batchMetrics, metrics)
  );
  const batchFullParse = parseTypeDeclarations(batchSource);
  assert.deepEqual(batch.routines, batchFullParse.routines);
  assert.deepEqual(batch.diagnostics, batchFullParse.diagnostics);
  assert.equal(batchMetrics.routineCount, batchRegions.length);
  assert.ok(batchMetrics.totalMs >= batchMetrics.symbolSetupMs);

  const librarySource = [
    'An byte is an byte.',
    'To bar:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To some an byte called valor:',
    '  Exit.',
    'To teste:',
    '  Some 1.',
    '  Bar.',
    '  Exit.'
  ].join('\n');
  const library = parseTypeDeclarations(librarySource);
  const workspaceSymbols = {
    declarations: library.declarations,
    globalVariables: library.globalVariables,
    routines: library.routines
  };
  const callerSyntax = parseTypeDeclarationSyntax(callerSource);
  const callerFullParse = parseTypeDeclarations(
    callerSource,
    workspaceSymbols
  );
  const callerRoutineRegions = callerSyntax.regions.filter(region =>
    region.kind === 'routine' && region.syntacticallyComplete
  );
  const callerWorklist = resolveRoutineSyntaxRegions(
    callerSource,
    callerSyntax,
    callerRoutineRegions,
    workspaceSymbols
  );
  assert.deepEqual(callerWorklist.routines, callerFullParse.routines);
  assert.deepEqual(
    callerWorklist.diagnostics,
    callerFullParse.diagnostics.filter(diagnostic =>
      callerRoutineRegions.some(region =>
        diagnostic.range.start >= region.range.start &&
        diagnostic.range.end <= region.range.end
      )
    )
  );

  assert.ok(resolvedRoutineCount > 0);
  assert.equal(profileSamples.length, resolvedRoutineCount);
  assert.ok(profileSamples.every(sample =>
    sample.routineCount === 1 &&
    sample.routineCandidates >= sample.routineCount &&
    sample.totalMs >= sample.symbolSetupMs
  ));
});

test('resolves routine statements incrementally with full-pass equivalence', () => {
  const source = [
    'An byte is an byte.',
    'To some an byte called valor:',
    '  Exit.',
    'To bar:',
    '  Exit.',
    'To teste:',
    '  Some 1.',
    '  Bar.',
    '  Exit.'
  ].join('\n');
  const fullParse = parseTypeDeclarations(source);
  const lazyParse = parseTypeDeclarations(
    source,
    undefined,
    undefined,
    { resolveRoutineCalls: false }
  );
  const candidates = lazyParse.routines;
  for (const routine of lazyParse.routines) {
    const workItems = getRoutineStatementWorkItems(
      lazyParse.parserSource,
      routine
    );
    let state = {
      hasValidBooleanReturn: false,
      hasDecodeInstruction: false
    };
    for (let index = 0; index < workItems.length; index++) {
      const result = resolveRoutineStatementWorkItem(
        lazyParse.parserSource,
        routine,
        workItems[index],
        candidates,
        lazyParse.globalVariables,
        lazyParse.symbols,
        state,
        index === workItems.length - 1
      );
      state = result.state;
      lazyParse.diagnostics.push(...result.diagnostics);
    }
  }

  assert.deepEqual(lazyParse.routines, fullParse.routines);
  assert.deepEqual(lazyParse.diagnostics, fullParse.diagnostics);
  assert.deepEqual(
    getParsedReferences(lazyParse),
    getParsedReferences(fullParse)
  );
});

test('resolves a type magnitude used as a routine argument', () => {
  const source = [
    'An número is an record.',
    'To adicione an número called parcela into an número called total:',
    '  Exit.',
    'To faça algo with an número:',
    '  Adicione a magnitude dum byte into the número.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length > 0);
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.name, 'adicione');
  assert.equal(call?.arguments[0].name, 'a magnitude dum byte');
  assert.deepEqual(
    call?.typeReferences?.map(reference => reference.name),
    ['byte']
  );
});

test('resolves possessive field and type-owner accesses', () => {
  const source = [
    'A number is a byte.',
    'A byte is a record.',
    'A person is a record with a number called age.',
    'The person is a person.',
    'Routine to use a number called value:',
    '  Exit.',
    'Routine to run something with a number called unused:',
    "  Use the person's age.",
    "  Use a byte's magnitude."
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const target = parsed.routines.find(routine =>
    routine.name.normalizedName === 'use'
  );
  const caller = parsed.routines.find(routine =>
    source.slice(routine.bodyRange.start, routine.bodyRange.end)
      .includes("person's age")
  );
  const numberType = parsed.declarations.find(declaration =>
    declaration.name.normalizedName === 'number'
  )?.name;
  assert.ok(target);
  assert.ok(caller);
  assert.ok(numberType);
  target.parameters = [{
    name: {
      name: 'value',
      normalizedName: 'value',
      range: target.name.range
    },
    type: numberType,
    grammaticalNumber: 'singular'
  }];

  let state = {
    hasValidBooleanReturn: false,
    hasDecodeInstruction: false
  };
  const diagnostics = [];
  const workItems = getRoutineStatementWorkItems(source, caller);
  for (let index = 0; index < workItems.length; index++) {
    const result = resolveRoutineStatementWorkItem(
      source,
      caller,
      workItems[index],
      [target],
      parsed.globalVariables,
      parsed.symbols,
      state,
      index === workItems.length - 1
    );
    state = result.state;
    diagnostics.push(...result.diagnostics);
  }

  assert.deepEqual(diagnostics, []);
  assert.equal(caller.calls.length, 2);
  assert.deepEqual(
    caller.calls[0].fieldAccesses?.map(access => access.target.name.name),
    ['age']
  );
  assert.deepEqual(
    caller.calls[0].variableAccesses?.map(access => access.reference.name),
    ['person']
  );
  assert.equal(caller.calls[1].target, target);
});

test('parses type-first possessive computed-field headers', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    "Routine to put a byte's magnitude into a number:"
  ].join('\n'));
  const computedField = parsed.routines.find(routine =>
    routine.computedField?.name.normalizedName === 'magnitude'
  )?.computedField;

  assert.equal(computedField?.structureType.normalizedName, 'byte');
  assert.equal(computedField?.globalVariable, undefined);
});

test('resolves contracted address and content operators in routine arguments', () => {
  const source = [
    'An número is an record.',
    'An pointer is an pointer into an número.',
    'An pbyte is an pointer into an byte.',
    'To adicione an pbyte called endereço into an número called total:',
    '  Exit.',
    'To adicione an número called valor into an número called total:',
    '  Exit.',
    'To use an pbyte:',
    '  Exit.',
    'To use an byte:',
    '  Exit.',
    'To use an número:',
    '  Exit.',
    'To faça algo with an número:',
    '  Adicione the endereçamento dum byte into the número.',
    '  Adicione the conteúdo dum pointer into the número.',
    '  Use the conteúdo dum pbyte.',
    '  Use a magnitude duma record.',
    '  Use a magnitude duns bytes.',
    '  Use a magnitude dumas estruturas.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length === 6);

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.parameters[0].type.name),
    ['pbyte', 'número', 'byte', 'número', 'número', 'número']
  );
  assert.deepEqual(
    caller?.calls.map(call => call.typeReferences?.[0].name),
    ['byte', 'pointer', 'pbyte', 'record', 'bytes', 'estruturas']
  );
});

test('resolves scalar arguments after alternate right-shift predicates', () => {
  const { documents } = createWorkspace([
    {
      name: 'Tipos.plain',
      text: [
        'An número is an record.',
        'An unidade is an número.',
        'An bit is an unidade.',
        'An código da cor is an número.'
      ].join('\n')
    },
    {
      name: 'Rotinas.plain',
      text: [
        'To desloque an número  into a direita uns bits;',
        'To desloque an número uns bits into a direita:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'teste.plain',
      text: [
        'To converta an código da cor into an número:',
        '  Desloque the código da cor into a direita 0 bits.',
        '  Desloque the código da cor into a direita 8 bits.'
      ].join('\n')
    }
  ]);
  const parsed = documents.find(document =>
    document.uri.endsWith('/teste.plain')
  ).parsed;
  const caller = parsed.routines.find(routine =>
    routine.parameters.some(parameter =>
      parameter.type.normalizedName === 'código da cor'
    )
  );

  assert.deepEqual(documents.flatMap(document => document.parsed.diagnostics), []);
  assert.deepEqual(
    caller.calls.map(call =>
      call.arguments.map(argument => argument.name)
    ),
    [
      ['the código da cor', '0 bits'],
      ['the código da cor', '8 bits']
    ]
  );
  assert.ok(caller.calls.every(call => call.target?.name.normalizedName === 'desloque'));
});

test('splits cross-file calls using alternate routine parameter separators', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An unidade is an número.',
        'An bit is an unidade.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To desloque an número uns bits into a esquerda;',
        'To desloque an número into a esquerda uns bits:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To teste an número called valor and uns bits denominados contagem de deslocamentos:',
        '  Desloque the valor into a esquerda [using] a contagem de deslocamentos.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.equal(caller.calls[0].target.name.normalizedName, 'desloque');
  assert.deepEqual(
    caller.calls[0].arguments.map(argument => argument.name),
    ['the valor', 'a contagem de deslocamentos']
  );
  assert.deepEqual(
    caller.calls[0].target.parameters.map(parameter => parameter.type.name),
    ['número', 'bits']
  );
});

test('filters routine candidates by argument types without changing separator fallback', () => {
  const source = [
    'An número is an record.',
    'An localização is an record.',
    'An par de números is an record.',
    'An imagem is an record.',
    'An caixa is an record.',
    'An índice is an número.',
    'An twip is an número.',
    'To mova an índice sobre an número: Exit.',
    'To mova an imagem using uns twips: Exit.',
    'To mova an imagem using an par de números: Exit.',
    'To mova an localização into an par de números: Exit.',
    'To mova an caixa using an par de números: Exit.',
    'To mova an localização using uns números denominados x and uns números denominados y: Exit.',
    'To mova an localização using an par de números: Exit.',
    'To teste with an localização denominada localização and an par de números called par de números:',
    '  Mova a localização using the par de números.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    undefined,
    { preferMostSpecificRoutineCandidates: false }
  );
  const caller = optimized.routines.find(routine =>
    routine.name.normalizedName === 'teste with'
  );
  const call = caller?.calls[0];
  const callProfile = optimizedMetrics.routineResolutionProfile.slowestCalls.find(
    profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === 'Mova a localização using the par de números'
  );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(call?.target?.parameters[0].type.normalizedName, 'localização');
  assert.equal(call?.target?.parameters[1].type.normalizedName, 'par de números');
  assert.equal(callProfile?.candidatesExamined, 2);
  assert.ok(callProfile?.candidatesRejectedByTypeCompatibility);
});

test('filters routine candidates by the first argument when later arguments are expressions', () => {
  const source = [
    'An número is an record.',
    'An string is an record.',
    'An figura is an record.',
    'An cor is an record.',
    'To pinte an string using an número and an cor: Exit.',
    'To pinte an figura using an número and an cor: Exit.',
    'To pinte an figura: Exit.',
    'To teste with an string denominada texto and an número called número and an cor denominada cor:',
    '  Pinte the texto using the número plus 1 and a cor.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const caller = optimized.routines.find(routine =>
    routine.name.normalizedName === 'teste with'
  );
  const profileFor = metrics =>
    metrics.routineResolutionProfile.slowestCalls.find(profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') ===
        'Pinte the texto using the número plus 1 and a cor'
    );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'string');
  assert.equal(profileFor(optimizedMetrics)?.candidatesExamined, 1);
  assert.equal(profileFor(completeMetrics)?.candidatesExamined, 3);
});

test('filters routine candidates using types resolved from structure fields', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An par de números is an record.',
    'An localização is an par de números.',
    'An origem is an localização.',
    'An imagem is an record.',
    'An caixa de texto is an record with an origem denominada origem.',
    'An valor da diferença is an par de números.',
    'To mova an localização using an par de números: Exit.',
    'To mova an imagem using uns twips: Exit.',
    'To mova an imagem using an par de números: Exit.',
    'To mova an imagem using uns números denominados x and uns números denominados y: Exit.',
    'To teste an caixa de texto and an valor da diferença:',
    '  Mova a origem desta caixa de texto using the valor da diferença.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    result => { metrics = result; }
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller?.calls[0];
  const callProfile = metrics.routineResolutionProfile.slowestCalls.find(
    profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') ===
        'Mova a origem desta caixa de texto using the valor da diferença'
  );

  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['a origem desta caixa de texto', 'the valor da diferença']
  );
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['localização', 'par de números']
  );
  assert.equal(callProfile?.candidatesExamined, 1);
  assert.ok(
    callProfile?.candidatesRejectedByArgumentCount ||
      callProfile?.candidatesRejectedBySeparatorMismatch
  );
});

test('filters routine candidates using computed and declared field types', () => {
  const source = [
    'An número is an record.',
    'An string is an record.',
    'An imagem is an record.',
    'An pixel is an número.',
    'An largura is an número.',
    'An caixa is an record.',
    'An caixa real is an record with an número called largura.',
    'To atribua an número into an largura: Exit.',
    'To atribua an string into an largura: Exit.',
    'To atribua an imagem into an largura: Exit.',
    'To put a largura duma caixa into an número: Exit.',
    'To teste an caixa and an caixa real:',
    '  Put a largura desta caixa into an largura.',
    '  Put a largura desta caixa real into an largura.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const caller = optimized.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const profileFor = (metrics, statement) =>
    metrics.routineResolutionProfile.slowestCalls.find(profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') ===
        statement
    );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.ok(caller?.calls[0].computedFieldAccesses?.some(access =>
    access.target.computedField?.name.normalizedName === 'largura'
  ));
  assert.ok(caller?.calls[1].fieldAccesses?.some(access =>
    access.target.name.normalizedName === 'largura'
  ));
  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'número');
  assert.equal(
    profileFor(
      optimizedMetrics,
      'Put a largura desta caixa into an largura'
    )?.candidatesExamined,
    1
  );
  assert.equal(
    profileFor(
      optimizedMetrics,
      'Put a largura desta caixa real into an largura'
    )?.candidatesExamined,
    1
  );
  assert.ok(
    (profileFor(
      completeMetrics,
      'Put a largura desta caixa into an largura'
    )?.candidatesExamined ?? 0) > 1
  );
  assert.ok(
    (profileFor(
      completeMetrics,
      'Put a largura desta caixa real into an largura'
    )?.candidatesExamined ?? 0) > 1
  );
});

test.skip('preserves routine resolution for the real plain regression fixture', () => {
  const fixtureDirectory = path.join(__dirname, '../testes');
  const fixtureNames = readdirSync(fixtureDirectory)
    .filter(name => name.endsWith('.plain'));
  const sources = fixtureNames.map(name => ({
    name,
    source: readFileSync(path.join(fixtureDirectory, name), 'latin1')
  }));
  const baseParses = sources.map(({ source }) =>
    parseTypeDeclarations(source)
  );
  const catalog = {
    declarations: baseParses.flatMap(parsed => parsed.declarations),
    globalVariables: baseParses.flatMap(parsed => parsed.globalVariables),
    routines: baseParses.flatMap(parsed => parsed.routines)
  };
  const affectedFixtureNames = ['arquivo (19).plain'];

  for (const name of affectedFixtureNames) {
    const source = sources.find(fixture => fixture.name === name)?.source;
    assert.ok(source, `Missing plain fixture ${name}.`);
    const optimized = parseTypeDeclarations(source, catalog);
    const complete = parseTypeDeclarations(
      source,
      catalog,
      undefined,
      { preferMostSpecificRoutineCandidates: false }
    );
    const relevantDiagnostics = (parsed) => parsed.diagnostics
      .filter(diagnostic =>
        diagnostic.message.startsWith('No compatible routine found') ||
        diagnostic.message.startsWith('Unknown variable "') &&
          diagnostic.message.includes(' passed to routine "atribua"')
      )
      .map(({ message, range }) => ({ message, range }));

    assert.deepEqual(
      relevantDiagnostics(optimized),
      relevantDiagnostics(complete),
      `Optimized diagnostics differed for ${name}.`
    );
  }
});

test('uses plain numeric literals to filter multi-parameter overloads', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An string is an record.',
    'An subtexto is an string.',
    'An par de números is an record.',
    'An imagem is an record.',
    'To mova an imagem using an par de números: Exit.',
    'To mova an subtexto using an par de números: Exit.',
    'To mova an subtexto using an número: Exit.',
    'To mova an subtexto using uns twips: Exit.',
    'To teste with an subtexto called subtexto:',
    '  Mova the subtexto using 1.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const caller = optimized.routines.find(routine =>
    routine.name.normalizedName === 'teste with'
  );
  const call = caller?.calls[0];
  const findCallProfile = metrics =>
    metrics.routineResolutionProfile.slowestCalls.find(profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === 'Mova the subtexto using 1'
    );
  const optimizedProfile = findCallProfile(optimizedMetrics);
  const completeProfile = findCallProfile(completeMetrics);

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['subtexto', 'twips']
  );
  assert.equal(optimizedProfile?.candidatesExamined, 2);
  assert.ok(optimizedProfile?.candidatesRejectedByTypeCompatibility >= 2);
  assert.equal(completeProfile?.candidatesExamined, 4);
});

test('does not resolve a plain integer literal to a structure parameter', () => {
  const source = [
    'An par de números is an record.',
    'To receba an par de números: Exit.',
    'To teste:',
    '  Receba 1.',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.equal(caller?.calls[0].target, undefined);
  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('prefers a separator-aligned overload over a scalar-tail fallback', () => {
  const source = [
    'An número is an record.',
    'An caixa is an record.',
    'An twip is an número.',
    'To mova uns twips: Exit.',
    'To mova an caixa into baixo uns twips: Exit.',
    'To teste with an caixa denominada caixa:',
    '  Mova a caixa into baixo 24 twips.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    value => { metrics = value; }
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste with'
  );
  const call = caller?.calls[0];
  const callProfile = metrics.routineResolutionProfile.slowestCalls.find(
    profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === 'Mova a caixa into baixo 24 twips'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['caixa', 'twips']
  );
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['a caixa', '24 twips']
  );
  assert.equal(callProfile?.candidatesExamined, 1);
});

test('resolves range conditions with numeric arguments from cross-file boolean overloads', () => {
  const { documents } = createWorkspace([
    {
      name: 'Tipos.plain',
      text: [
        'An número is an record.',
        'An string is an record.',
        'An query byte is an string.'
      ].join('\n')
    },
    {
      name: 'Funções.plain',
      text: [
        ...Array(200).fill(''),
        'To decide if an byte está entre an segundo byte and an terceiro byte:',
        '  Diga sim.',
        'To decide if an byte está entre an número and an segundo número:',
        '  Diga sim.'
      ].join('\n')
    },
    {
      name: 'Rotinas.plain',
      text: [
        'To converta an byte into an query byte:',
        '  Se the byte estiver entre 48 and 57, retorne.',
        '  Se the byte estiver entre 65 and 90, retorne.',
        '  Se the byte estiver entre 97 and 122, retorne.'
      ].join('\n')
    }
  ]);
  const routines = documents.find(document =>
    document.uri.endsWith('/Rotinas.plain')
  ).parsed.routines;
  const caller = routines.find(routine =>
    routine.parameters.some(parameter =>
      parameter.type.normalizedName === 'query byte'
    )
  );

  assert.deepEqual(
    documents.flatMap(document => document.parsed.diagnostics).filter(diagnostic =>
      diagnostic.message.startsWith('No boolean function found')
    ),
    []
  );
  assert.deepEqual(
    caller.conditionals.map(conditional =>
      conditional.target?.parameters.map(parameter => parameter.type.name)
    ),
    Array(3).fill(['byte', 'byte', 'byte'])
  );
});

test('excludes a boolean function qualifier from its condition arguments', () => {
  const source = [
    'An string is an record.',
    'An subtexto is an string.',
    'The subtexto is an subtexto.',
    'The texto pesquisado is an string.',
    'To decide if an string is an segunda string (comparação de caracteres acentuados):',
    '  Diga sim.',
    'To teste:',
    '  Se the subtexto for the texto pesquisado (comparação de caracteres acentuados), retorne.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const conditional = caller.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional.target?.qualifier, '(comparação de caracteres acentuados)');
  assert.deepEqual(
    conditional.conditionArguments.map(argument => argument.name),
    ['the subtexto', 'the texto pesquisado']
  );
});

test('resolves boolean conditions with a trailing routine-name suffix', () => {
  const parsed = parseTypeDeclarations([
    'An tipo is an record.',
    'An string is an record.',
    'To decide if an tipo pode ser reduzido into an string using the nome do tipo primitivo:',
    '  Diga sim.',
    'To teste an tipo:',
    '  Se the tipo não puder ser reduzido into "lista" using the nome do tipo primitivo, retorne.',
    '  Exit.'
  ].join('\n'));
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(predicate?.parameters[1].type.normalizedName, 'string');
  assert.equal(
    predicate?.trailingNameSuffix,
    'using the nome do tipo primitivo'
  );
  assert.equal(conditional?.target, predicate);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the tipo', '"lista"']
  );
});

test('resolves boolean conditions with plural partitive arguments', () => {
  const parsed = parseTypeDeclarations([
    'An elemento is an record.',
    'To decide if alguns dentre uns elementos are válidos:',
    '  Diga sim.',
    'To teste uns elementos:',
    '  Se alguns dentre os elementos forem válidos, retorne.',
    '  Exit.'
  ].join('\n'));
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target, predicate);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['os elementos']
  );
});

test('does not split conditional conditions at commas inside string literals', () => {
  const parsed = parseTypeDeclarations([
    'An string is an record.',
    'To decide if an string is an string denominada outra:',
    '  Diga sim.',
    'To decide if an string está vazia:',
    '  Se a string for ",", diga sim.',
    '  Diga não.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'está vazia'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.isBooleanFunction, true);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['a string', '","']
  );
});

test('declares locals introduced by indefinite articles in boolean conditions', () => {
  const source = [
    'An sinalizador is an record.',
    'To decide if an sinalizador está ativo:',
    '  Diga sim.',
    'To ative an sinalizador:',
    '  Exit.',
    'To teste:',
    '  Se an sinalizador estiver ativo, ative the sinalizador.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const condition = caller?.conditionals[0];
  const localVariable = caller?.localVariables.find(variable =>
    variable.name.normalizedName === 'sinalizador'
  );
  const conditionOffset = source.indexOf('sinalizador estiver');
  const analysis = getDocumentAnalysis(parsed, source.length);
  const conditionReference = analysis.findReferenceAt(conditionOffset);

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(condition?.predicateCall?.localVariables?.[0], localVariable);
  assert.equal(localVariable?.type.normalizedName, 'sinalizador');
  assert.equal(
    caller?.calls.find(call => call.name.name === 'ative')?.target?.name.normalizedName,
    'ative'
  );
  assert.equal(conditionReference?.kind, 'variable');
  assert.equal(conditionReference?.declaration, true);
  assert.equal(analysis.getDeclaration(conditionReference)?.name, 'sinalizador');
});

test('resolves boolean condition contractions as parameter separators', () => {
  const source = [
    'An posicionamento is an record.',
    'An cursor de texto is an posicionamento.',
    'An caixa de texto is an record with an cursor de texto.',
    'To decide if the cursor de texto de an caixa de texto está sobre a última linha reta:',
    '  Diga sim.',
    'To teste using an caixa de texto:',
    '  Se the cursor de texto dessa caixa de texto estiver sobre a última linha reta, retorne.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.conditionals.length > 0
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.name.name, 'está sobre a última linha reta');
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['caixa de texto']
  );
  assert.deepEqual(conditional?.predicateCall?.fieldAccesses ?? [], []);
  assert.deepEqual(
    conditional?.predicateCall?.variableAccesses?.map(access =>
      access.reference.name
    ),
    ['caixa de texto']
  );
});

test('infers a local variable from a contracted type in an assignment destination', () => {
  const source = [
    'An número is an record.',
    'An byte is an record.',
    'An pointer is an record with 4 bytes.',
    'An caractere inicial is an pointer into an byte.',
    'An caractere final is an pointer into an byte.',
    'An string is an record with an caractere inicial and an caractere final.',
    'An subtexto is an string.',
    'A string is an string.',
    'To decide if an pointer is maior do que an segundo pointer:',
    '  Diga sim.',
    'To decide if an string is an segunda string (comparação de caracteres acentuados):',
    '  Diga sim.',
    'To mova an string using an número:',
    '  Exit.',
    'To teste (wrapped caixa de texto):',
    '  Put the caractere inicial desta string plus 1 ao caractere inicial dum subtexto.',
    '  Se the caractere final deste subtexto for maior do que the caractere final desta string, retorne.',
    '  Se the subtexto for a string (comparação de caracteres acentuados), retorne.',
    '  Mova the subtexto using 1.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'subtexto' &&
    variable.type.normalizedName === 'subtexto'
  ));
  assert.deepEqual(
    caller.conditionals.map(conditional =>
      conditional.target?.parameters.map(parameter => parameter.type.normalizedName)
    ),
    [['pointer', 'pointer'], ['string', 'string']]
  );
  assert.equal(caller.calls.at(-1).target?.name.normalizedName, 'mova');
});

test('resolves all arithmetic operators for pointer and numeric operands', () => {
  const header = [
    'An pointer is an record.',
    'An pbyte is an pointer into an byte.',
    'An pnúmero is an pointer into an número.',
    'An pointer derivado de byte is an pbyte.',
    'An pointer derivado de número is an pnúmero.',
    'An número is an record.',
    'An twip is an número.',
    'An quantidade de caracteres is uns twips.',
    'An fraction is an número.',
    'An octeto is an byte.',
    'To use an pointer: Exit.',
    'To use an byte: Exit.',
    'To use an número: Exit.',
    'To use an fraction: Exit.',
    'To teste an pointer derivado de byte called pointer de bytes and an pointer derivado de número called pointer de números and an octeto called byte and an quantidade de caracteres denominada número:'
  ];
  const pairs = [
    ['the pointer de bytes', 'the pointer de números', 'pointer'],
    ['the pointer de bytes', 'the número', 'pointer'],
    ['the número', 'the pointer de bytes', 'pointer'],
    ['the pointer de bytes', 'the byte', 'pointer'],
    ['the byte', 'the pointer de bytes', 'pointer'],
    ['the byte', 'the número', 'número'],
    ['the número', 'the byte', 'número'],
    ['the byte', 'the byte', 'byte'],
    ['the número', 'the número', 'número']
  ];
  const operators = ['plus', 'minus', 'times', 'divided by'];
  const calls = pairs.flatMap(([left, right]) =>
    operators.map(operator =>
      `  Use ${left} ${operator} ${right}.`
    )
  );
  const source = [...header, ...calls].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.calls.length === pairs.length * operators.length
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller?.calls.length, pairs.length * operators.length);
  assert.ok(caller?.calls.every(call => call.target?.name.normalizedName === 'use'));
  const resultCategories = caller?.calls.map(call =>
    call.target?.parameters[0].type.name === 'pointer'
      ? 'pointer'
      : 'numeric'
  );
  assert.deepEqual(
    resultCategories,
    pairs.flatMap(([, , resultType]) =>
      operators.map(() => resultType === 'pointer' ? 'pointer' : 'numeric')
    )
  );
});

test('resolves scalar units in compound arithmetic routine arguments', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An pixel are 15 twips.',
    'An px are 15 twips.',
    'An coordenada is uns twips.',
    'An par de números is an record with',
    '  An número called número X and',
    '  An número called número Y.',
    'An localização is an par de números with',
    '  An coordenada denominada coordenada X and',
    '  An coordenada denominada coordenada Y.',
    'To multiplique an par de números por an número:',
    '  Exit.',
    'To adicione an número into an segundo número:',
    '  Exit.',
    'To teste an localização denominada centro and an segunda localização:',
    '  Multiplique a segunda localização por 24 px.',
    '  Adicione a coordenada X deste centro minus 299 pixels into a coordenada X desta segunda localização.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.name.normalizedName),
    ['multiplique', 'adicione']
  );
});

test('preserves a scalar quantity type when divided by a unitless number', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An quantidade de twips is uns twips.',
    'Os twips are uns twips.',
    'To mova uns twips:',
    '  Exit.',
    'To teste:',
    '  Mova os twips divided by 8.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'mova');
  assert.equal(call.target.parameters[0].type.normalizedName, 'twips');
});

test('preserves a scalar unit when multiplied by a fractional literal', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An largura is uns twips.',
    'An quantidade de caracteres is uns twips.',
    'An fraction is an record with an número called numerador and an número called denominador.',
    'An caixa is an record.',
    'To escolha aleatoriamente an número entre an segundo número and an terceiro número:',
    '  Exit.',
    'To put a largura duma caixa into an largura:',
    '  Exit.',
    'To mova an caixa perto da esquerda de an segunda caixa:',
    '  Escolha aleatoriamente an quantidade de caracteres entre 0 and a largura desta caixa times 3/4.',
    '  Escolha aleatoriamente an quantidade de caracteres entre 0 and 3/4 times a largura desta caixa.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'mova'
  );
  const calls = caller?.calls ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'escolha aleatoriamente'
  ));
  assert.deepEqual(calls.map(call => call.arguments.map(argument =>
    argument.name
  )), [
    [
      'quantidade de caracteres',
      '0',
      'a largura desta caixa times 3/4'
    ],
    [
      'quantidade de caracteres',
      '0',
      '3/4 times a largura desta caixa'
    ]
  ]);
  assert.ok(calls.every(call =>
    call.computedFieldAccesses?.some(access =>
      access.target.computedField?.name.normalizedName === 'largura'
    )
  ));
});

test('resolves divided scalar arguments after contracted definite articles', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An quantidade de twips is uns twips.',
    'An caixa is an record with an número called coordenada X.',
    'To encolha an caixa por uns twips:',
    '  Exit.',
    'To teste an caixa and uns twips:',
    '  Encolha a caixa pelos twips divided by 2.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'encolha');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    'a caixa',
    'twips divided by 2'
  ]);
});

test('splits routine arguments at a typed parameter with no separator word', () => {
  const source = [
    'An número is an record.',
    'An linha reta is an record.',
    'An linha reta horizontal is an linha reta.',
    'An caixa is an record with an número.',
    'An fraction is an record.',
    'To faça an linha reta através de an caixa an fraction no caminho into cima desde a base;',
    'To imagine an linha reta através de an caixa an fraction no caminho into cima desde a base:',
    '  Exit.',
    'To teste using an linha reta horizontal and an caixa and an fraction:',
    '  Imagine a linha reta horizontal através dessa caixa a fraction no caminho into cima desde a base.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length > 0);
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.name.normalizedName, 'imagine');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    'a linha reta horizontal',
    'caixa',
    'a fraction'
  ]);
});

test('resolves scalar units passed to numeric structure parameters across files', () => {
  const typeSource = [
    'An número is an record.',
    'An twip is an número.',
    'An pixel are 15 twips.'
  ].join('\n');
  const routineSource = [
    'An caixa is an record.',
    'To encolha an caixa uns números denominados twips:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To teste with an caixa denominada caixa:',
    '  Encolha a caixa 1 pixel.',
    '  Exit.'
  ].join('\n');
  const baseParseOptions = {
    resolveRoutineCalls: false,
    resolveRoutineParameterTypes: false
  };
  const base = [
    parseTypeDeclarations(typeSource, undefined, undefined, baseParseOptions),
    parseTypeDeclarations(routineSource, undefined, undefined, baseParseOptions)
  ];
  const catalog = {
    declarations: base.flatMap(parsed => parsed.declarations),
    globalVariables: base.flatMap(parsed => parsed.globalVariables),
    routines: base.flatMap(parsed => parsed.routines)
  };
  const optimized = parseTypeDeclarations(callerSource, catalog);
  const complete = parseTypeDeclarations(
    callerSource,
    catalog,
    undefined,
    { preferMostSpecificRoutineCandidates: false }
  );
  const call = optimized.routines[0].calls[0];

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, []);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(call.target?.name.normalizedName, 'encolha');
  assert.deepEqual(call.arguments.map(argument => argument.name), [
    'a caixa',
    '1 pixel'
  ]);
});

test('resolves preserved original parameter names with the original parameter type', () => {
  const source = [
    'An número is an record.',
    'An ponto osmosiano is an número.',
    'An orientação is uns pontos osmosianos.',
    'An deslocamento vertical is an número.',
    'An deslocamento horizontal is an número.',
    'To normalize an orientação:',
    '  Exit.',
    'To obtenha an deslocamento vertical and an deslocamento horizontal using an orientação denominada orientação:',
    '  Preserve a orientação.',
    '  Normalize a orientação.',
    '  Normalize a orientação original.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'obtenha'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller.calls.length, 2);
  assert.ok(caller.calls.every(call =>
    call.target?.name.normalizedName === 'normalize'
  ));
  assert.equal(caller.preservedParameters.length, 1);
  assert.equal(
    caller.preservedParameters[0].originalName,
    'orientação original'
  );
  assert.ok(getParsedReferences(parsed).some(reference =>
    reference.kind === 'variable' &&
    reference.name === 'orientação' &&
    source.slice(reference.range.start, reference.range.end) === 'orientação' &&
    reference.scope === caller.range.start
  ));
  assert.ok(getParsedReferences(parsed).some(reference =>
    reference.kind === 'variable' &&
    reference.name === 'orientação' &&
    source.slice(reference.range.start, reference.range.end) === 'orientação original'
  ));
  const analysis = getDocumentAnalysis(parsed, source.length);
  const originalOffset = source.indexOf('orientação original');
  const originalReference = analysis.findReferenceAt(originalOffset);
  const declaration = analysis.getDeclaration(originalReference);
  assert.equal(declaration?.name, 'orientação');
  assert.ok(declaration?.range.start >= caller.range.start);
});

test('preserves a shared scalar scale through multiplication and division', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An coordenada is uns twips.',
    'An deslocamento horizontal is an número.',
    'A coordenada is an coordenada.',
    'The deslocamento horizontal is an deslocamento horizontal.',
    'Os twips are uns twips.',
    'To adicione an número into an segundo número:',
    '  Exit.',
    'To teste:',
    '  Adicione the deslocamento horizontal times os twips divided by 10000 into a coordenada.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'adicione');
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'the deslocamento horizontal times os twips divided by 10000',
      'a coordenada'
    ]
  );
});

test('matches trailing suffixes from alternate routine headers', () => {
  const source = [
    'An pointer is an record.',
    'An número is an record.',
    'An contagem is an número.',
    'An quantidade de bytes is an contagem.',
    'To arredonde an número into cima using a potência imediata de dois;',
    'To arredonde an número into cima using a próxima potência de dois;',
    'To arredonde an número into cima using a potência de dois:',
    '  Exit.',
    'To associe an pointer using an quantidade de bytes:',
    '  Arredonde a quantidade de bytes into cima using a próxima potência de dois.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.name.name === 'associe');
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(call?.target);
  assert.equal(call.target.name.normalizedName, 'arredonde');
  assert.equal(call.target.parameters[0].type.name, 'número');
  assert.deepEqual(call.arguments.map(argument => argument.name), [
    'a quantidade de bytes'
  ]);
});

test('resolves null checks on a computed field owner through pointer overloads', () => {
  const source = [
    'An pointer is an record.',
    'An lista is an pointer into an lista estruturada.',
    'An lista estruturada is an record.',
    'An caixa de texto is an lista.',
    'An número is an record.',
    'An malha quadriculada is an record.',
    'To decide if an pointer is an número;',
    'To decide if an pointer is an segundo pointer;',
    'To decide if an número is an segundo número:',
    '  Diga sim.',
    'To atribua a malha quadriculada duma caixa de texto into an malha quadriculada:',
    '  Se a caixa de texto for inexistente, retorne.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const computedFieldRoutine = parsed.routines.find(routine =>
    routine.computedField?.name.name === 'malha quadriculada'
  );
  const conditional = computedFieldRoutine?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.name.name, 'is ');
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['a caixa de texto', 'inexistente']
  );
});

test('keeps contracted division by computed fields inside routine arguments', () => {
  const source = [
    'An número is an record.',
    'An par de números is an record with',
    '  An número called número X and',
    '  An número called número Y.',
    'An localização is an par de números.',
    'An origem is an localização.',
    'An caixa de texto is an record.',
    'An malha quadriculada is an par de números.',
    'To put a origem duma caixa de texto into an localização: Exit.',
    'To put a malha quadriculada duma caixa de texto into an malha quadriculada: Exit.',
    'To atribua an par de números into an segundo par de números: Exit.',
    'To atualize an caixa de texto:',
    '  Put a origem desta caixa de texto dividided by the malha quadriculada desta caixa de texto into an par de números.',
    '  Put a origem desta caixa de texto dividided by the malha quadriculada desta caixa de texto into an par de números.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.name.name === 'atualize');
  const calls = caller?.calls ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(call => call.arguments.map(argument => argument.name)),
    [
      [
        'a origem desta caixa de texto dividided by the malha quadriculada desta caixa de texto',
        'par de números'
      ],
      [
        'a origem desta caixa de texto dividided by the malha quadriculada desta caixa de texto',
        'par de números'
      ]
    ]
  );
  for (const call of calls) {
    assert.equal(call.target?.name.normalizedName, 'atribua');
  }
});

test('caches repeated overload argument analysis without changing resolution', () => {
  const source = [
    'An número is an byte.',
    'The valor is an byte.',
    'To some an byte:',
    '  Exit.',
    'To some an número:',
    '  Exit.',
    'To teste:',
    '  Some the valor plus 2.',
    '  Exit.'
  ].join('\n');
  let metrics;
  let baselineMetrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    value => { metrics = value; }
  );
  const baseline = parseTypeDeclarations(
    source,
    undefined,
    value => { baselineMetrics = value; },
    { cacheRoutineArgumentTypes: false }
  );
  const call = parsed.routines[2].calls[0];
  const profile = metrics.routineResolutionProfile;
  const slowestCall = profile.slowestCalls[0];

  assert.deepEqual(parsed.routines, baseline.routines);
  assert.deepEqual(parsed.diagnostics, baseline.diagnostics);
  assert.equal(parsed.diagnostics.length, 0);
  assert.equal(call.target.parameters[0].type.name, 'número');
  assert.deepEqual(
    call.variableAccesses.map(access => access.reference.name),
    ['valor']
  );
  assert.equal(profile.candidatesReachingArgumentEvaluation, 2);
  assert.equal(profile.articleRangeCacheHits, 1);
  assert.equal(profile.routineExpressionParseCacheHits, 1);
  assert.equal(profile.expressionOperandResolutions, 2);
  assert.equal(profile.expressionOperandCacheHits, 2);
  assert.equal(profile.expressionOperandCacheMisses, 2);
  assert.ok(profile.argumentTypeCache.hits > 0);
  assert.ok(profile.argumentTypeCache.misses > 0);
  assert.ok(profile.argumentTypeCache.inferenceCalls >=
    profile.argumentTypeCache.misses);
  assert.ok(profile.argumentTypeCache.cacheTimeMs >=
    profile.argumentTypeCache.effectReplayMs);
  assert.ok(
    profile.argumentTypeCache.inferenceCalls <
    baselineMetrics.routineResolutionProfile.helpers.resolveRoutineArgumentType.calls
  );
  assert.equal(profile.parameterSeparatedArgumentsCacheHits, 0);
  assert.equal(slowestCall.candidatesExamined, 2);
  assert.equal(slowestCall.candidatesReachingArgumentEvaluation, 2);
  assert.equal(slowestCall.articleRangeCacheHits, 1);
  assert.equal(slowestCall.routineExpressionParseCacheHits, 1);
  assert.equal(slowestCall.expressionOperandResolutions, 2);
  assert.equal(slowestCall.expressionOperandCacheHits, 2);
  assert.equal(slowestCall.expressionOperandCacheMisses, 2);
  assert.ok(slowestCall.argumentTypeCache.hits > 0);
  assert.equal(slowestCall.helpers.resolveRoutineCall.calls, 1);
  assert.equal(slowestCall.helpers.hasArticleBeforeScalarLiteral.calls, 1);
  assert.equal(slowestCall.normalizedName, 'some');
  assert.equal(slowestCall.slowestCandidates.length, 2);
  assert.ok(slowestCall.slowestCandidates.every(candidate =>
    candidate.routineName === 'some' &&
    candidate.argumentCount === 1 &&
    candidate.durationMs >= candidate.argumentSplittingMs
  ));
});

test('tries the longest routine name first without changing overload resolution', () => {
  const source = [
    'An número is an byte.',
    'To pinte an byte:',
    '  Exit.',
    'To pinte and preencha an byte with an número:',
    '  Exit.',
    'To teste:',
    '  Pinte and preencha 1 with 2.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const call = optimized.routines[2].calls[0];
  const optimizedCallProfile =
    optimizedMetrics.routineResolutionProfile.slowestCalls[0];
  const completeCallProfile =
    completeMetrics.routineResolutionProfile.slowestCalls[0];

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(call.target.name.name, 'pinte and preencha');
  assert.equal(optimizedCallProfile.candidatesExamined, 1);
  assert.equal(completeCallProfile.candidatesExamined, 2);
});

test('falls back to shorter routine names when the most specific match fails', () => {
  const source = [
    'An número is an byte.',
    'To pinte an número:',
    '  Exit.',
    'To pinte and preencha an byte with an número:',
    '  Exit.',
    'To teste:',
    '  Pinte and preencha 1.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(
    optimizedMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    1
  );
  assert.equal(
    completeMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    2
  );
});

test('resolves a complete no-argument routine name before similar overloads', () => {
  const source = [
    'An número is an byte.',
    'To pinte an byte:',
    '  Exit.',
    'To pinte an número:',
    '  Exit.',
    'To pinte the Y maiúsculo:',
    '  Exit.',
    'To teste:',
    '  Pinte the Y maiúsculo.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(optimized.routines[3].calls[0].target.name.name, 'pinte the Y maiúsculo');
  assert.equal(
    optimizedMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    1
  );
  assert.equal(
    completeMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    1
  );
});

test('prefers a complete literal header over a compatible parameter overload', () => {
  const source = [
    'A letra y is an byte.',
    'into que se faça algo:',
    '  Pinte a letra y.',
    'into que se pinte an byte: retorne.',
    'into que se pinte a letra y: retorne.'
  ].join('\n');
  const optimized = parseTypeDeclarations(source);
  const complete = parseTypeDeclarations(
    source,
    undefined,
    undefined,
    { preferMostSpecificRoutineCandidates: false }
  );
  const call = optimized.routines[0].calls[0];

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(call.target.name.normalizedName, 'pinte a letra y');
  assert.equal(call.arguments.length, 0);
});

test('prefers matching trailing routine-name suffixes for scalar calls', () => {
  const source = [
    'An número is an byte.',
    'An unidade numérica is an número.',
    'An quadrado are 1440 unidades numéricas.',
    'To pinte an byte: Exit.',
    'To pinte uns quadrados: Exit.',
    'To pinte uns quadrados diagonal: Exit.',
    'To pinte uns quadrados na diagonal: Exit.',
    'To teste:',
    '  Pinte 1 quadrado na diagonal.',
    '  Pinte 2 quadrados na diagonal.',
    '  Pinte 1/2 quadrado na diagonal.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const calls = optimized.routines[4].calls;
  const profileFor = (metrics, statement) =>
    metrics.routineResolutionProfile.slowestCalls.find(call =>
      source.slice(call.rangeStart, call.rangeEnd) === statement
    );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call =>
    call.target.trailingNameSuffix === 'na diagonal'
  ));
  assert.deepEqual(
    calls.map(call => call.arguments[0].name),
    ['1 quadrado', '2 quadrados', '1/2 quadrado']
  );
  for (const statement of [
    'Pinte 1 quadrado na diagonal',
    'Pinte 2 quadrados na diagonal',
    'Pinte 1/2 quadrado na diagonal'
  ]) {
    assert.equal(profileFor(optimizedMetrics, statement).candidatesExamined, 1);
    assert.ok(profileFor(completeMetrics, statement).candidatesExamined > 1);
  }
});

test('filters scalar literal overloads by type before candidate evaluation', () => {
  const source = [
    'An número is an record.',
    'An unidade numérica is an número.',
    'An quadrado are 1440 unidades numéricas.',
    'An caixa is an record.',
    'To pinte an byte: Exit.',
    'To pinte an caixa: Exit.',
    'To pinte an número: Exit.',
    'To pinte an quadrado: Exit.',
    'To pinte uns quadrados: Exit.',
    'To pinte uns quadrados na diagonal: Exit.',
    'To teste:',
    '  Pinte 1 quadrado.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const call = optimized.routines[6].calls[0];
  const optimizedCall =
    optimizedMetrics.routineResolutionProfile.slowestCalls[0];
  const completeCall =
    completeMetrics.routineResolutionProfile.slowestCalls[0];

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(call.target.parameters[0].grammaticalNumber, 'plural');
  assert.equal(call.target.parameters[0].type.normalizedName, 'quadrados');
  assert.equal(optimizedCall.candidatesExamined, 1);
  assert.ok(optimizedCall.candidatesRejectedByTypeCompatibility >= 4);
  assert.equal(completeCall.candidatesExamined, 6);
});

test('falls back when a matching trailing routine-name suffix has incompatible arguments', () => {
  const source = [
    'An número is an byte.',
    'An unidade numérica is an número.',
    'An quadrado are 1440 unidades numéricas.',
    'An string is an record.',
    'To pinte uns quadrados: Exit.',
    'To pinte an string na diagonal: Exit.',
    'To teste:',
    '  Pinte 1 quadrado na diagonal.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    value => { metrics = value; }
  );
  const call = parsed.routines[2].calls[0];
  const profile = metrics.routineResolutionProfile.slowestCalls[0];

  assert.equal(call.target.trailingNameSuffix, undefined);
  assert.equal(call.target.parameters[0].type.normalizedName, 'quadrados');
  assert.equal(profile.candidatesExamined, 1);
});

test('uses literal types to skip incompatible single-parameter overloads', () => {
  const source = [
    'An string is an record.',
    'An texto hexadecimal is an record.',
    'To pinte an byte: Exit.',
    'To pinte an string: Exit.',
    'To pinte an texto hexadecimal: Exit.',
    'To teste:',
    '  Pinte "João".',
    '  Pinte $c0de.',
    '  Pinte 123.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const calls = optimized.routines[3].calls;
  const optimizedCalls = optimizedMetrics.routineResolutionProfile.slowestCalls;
  const completeCalls = completeMetrics.routineResolutionProfile.slowestCalls;

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.deepEqual(
    calls.map(call => call.target.parameters[0].type.normalizedName),
    ['string', 'texto hexadecimal', 'byte']
  );
  assert.ok(optimizedCalls.every(call => call.candidatesExamined === 1));
  assert.ok(completeCalls.every(call => call.candidatesExamined === 3));
  assert.ok(optimizedCalls.every(call =>
    call.candidatesRejectedByTypeCompatibility === 2
  ));
});

test('does not match sibling scalar types when resolving routine overloads', () => {
  const source = [
    'An número is an record.',
    'An luminosidade is an número.',
    'An brilho is an luminosidade.',
    'An percentual is an número.',
    'An cor is an record with an luminosidade.',
    'To escolha aleatoriamente an número entre an segundo número and an terceiro número:',
    '  Exit.',
    'To escolha aleatoriamente an luminosidade entre an percentual and an segundo percentual:',
    '  Exit.',
    'To escolha aleatoriamente an cor entre an segunda cor and an terceira cor:',
    '  Escolha aleatoriamente a luminosidade desta cor entre a luminosidade desta segunda cor and a luminosidade desta terceira cor.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.parameters[0]?.type.normalizedName === 'cor' &&
    routine.parameters.length === 3
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.parameters[0].type.normalizedName, 'número');
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['número', 'número', 'número']
  );
});

test('accepts a base-type number literal for a derived scalar but rejects base variables', () => {
  const source = [
    'An número is an record.',
    'An contagem is an número.',
    'An quantidade is an número.',
    'into que se duplique an contagem:',
    '  Exit.',
    'into que se teste:',
    '  Duplique 123.',
    '  Duplique a quantidade.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'contagem');
  assert.equal(caller?.calls[1].target, undefined);
  assert.equal(
    parsed.diagnostics.filter(diagnostic =>
      diagnostic.message.startsWith('No compatible routine found')
    ).length,
    1
  );
});

test('filters incompatible literal arguments after splitting multi-parameter calls', () => {
  const source = [
    'An string is an record.',
    'An texto hexadecimal is an record.',
    'To combine an string with an byte: Exit.',
    'To combine an byte with an texto hexadecimal: Exit.',
    'To combine an string with an texto hexadecimal: Exit.',
    'To teste:',
    '  Combine "João" with $c0de.',
    '  Exit.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const call = optimized.routines[3].calls[0];
  const optimizedCall =
    optimizedMetrics.routineResolutionProfile.slowestCalls[0];
  const completeCall =
    completeMetrics.routineResolutionProfile.slowestCalls[0];

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.deepEqual(
    call.target.parameters.map(parameter => parameter.type.normalizedName),
    ['string', 'texto hexadecimal']
  );
  assert.ok(
    optimizedCall.expressionTypeResolutions <
    completeCall.expressionTypeResolutions
  );
});

test('does not treat hexadecimal digits as routine argument separators', () => {
  const parsed = parseTypeDeclarations([
    'An texto hexadecimal is an record.',
    'An endereço is an record.',
    'An fragmento is an record.',
    'The endereço is an endereço.',
    'To acrescente an texto hexadecimal and an endereço into an fragmento:',
    '  Exit.',
    'To teste with an fragmento:',
    '  Acrescente $E8 and the endereço into the fragmento.',
    '  Acrescente $e8 and the endereço into the fragmento.',
    '  Exit.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste with'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.name.normalizedName),
    ['acrescente', 'acrescente']
  );
  assert.deepEqual(
    caller?.calls.map(call => call.arguments.map(argument => argument.name)),
    [
      ['$E8', 'the endereço', 'the fragmento'],
      ['$e8', 'the endereço', 'the fragmento']
    ]
  );
});

test('tries a derived-type overload first and stops after an exact match', () => {
  const source = [
    'An caractere is an byte.',
    'The x is an caractere.',
    'into que se execute the programa:',
    '  faça algo with the x.',
    'into que se faça algo with an byte: retorne.',
    'into que se faça algo with an caractere: retorne.'
  ].join('\n');
  let optimizedMetrics;
  let completeMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    metrics => { completeMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const optimizedCall =
    optimizedMetrics.routineResolutionProfile.slowestCalls[0];
  const completeCall =
    completeMetrics.routineResolutionProfile.slowestCalls[0];

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(
    optimized.routines[0].calls[0].target.parameters[0].type.normalizedName,
    'caractere'
  );
  assert.equal(optimizedCall.candidatesExamined, 1);
  assert.equal(completeCall.candidatesExamined, 2);

  const fallbackSource = source.replace(
    'The x is an caractere.',
    'The x is an byte.'
  );
  let fallbackMetrics;
  const fallback = parseTypeDeclarations(
    fallbackSource,
    undefined,
    metrics => { fallbackMetrics = metrics; }
  );
  assert.equal(
    fallback.routines[0].calls[0].target.parameters[0].type.normalizedName,
    'byte'
  );
  assert.equal(
    fallbackMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    2
  );
});

test('rejects overloads with a different parameter order before resolving them', () => {
  const source = [
    'The x is an byte.',
    'The y is an record.',
    'into que se faça algo:',
    '  faça algo with the x and the y.',
    '  faça algo with the y and the x.',
    '  faça algo with the x and y and the y.',
    'into que se faça algo with an byte and an record: retorne.',
    'into que se faça algo with an record and an byte: retorne.'
  ].join('\n');
  let optimizedMetrics;
  const optimized = parseTypeDeclarations(
    source,
    undefined,
    metrics => { optimizedMetrics = metrics; }
  );
  const complete = parseTypeDeclarations(
    source,
    undefined,
    undefined,
    { preferMostSpecificRoutineCandidates: false }
  );
  const profileFor = statement =>
    optimizedMetrics.routineResolutionProfile.slowestCalls.find(call =>
      source.slice(call.rangeStart, call.rangeEnd) === statement
    );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.deepEqual(
    optimized.routines[0].calls.map(call =>
      call.target?.parameters.map(parameter => parameter.type.normalizedName)
    ),
    [['byte', 'record'], ['record', 'byte'], undefined]
  );
  assert.equal(profileFor('faça algo with the x and the y').candidatesExamined, 1);
  assert.equal(profileFor('faça algo with the y and the x').candidatesExamined, 1);
  assert.equal(profileFor('faça algo with the x and y and the y').resolved, false);
});

test('replays cached argument effects for expressions, fields, variables, and casts', () => {
  const source = [
    'An cifra binária is an byte.',
    'An cifra hexadecimal is an byte.',
    'An posição is an record.',
    'An localização is an record with An posição denominada posição X.',
    'An retângulo is an record with An posição denominada posição X1, An posição denominada posição X2.',
    'An string is an record.',
    'The usuário is an string.',
    'To receba an byte:',
    '  Exit.',
    'To receba an cifra binária:',
    '  Exit.',
    'To receba an cifra hexadecimal:',
    '  Exit.',
    'To receba an posição:',
    '  Exit.',
    'To receba an string:',
    '  Exit.',
    'To put the centro dum retângulo into an localização:',
    '  Put a posição X1 deste retângulo plus a posição X2 deste retângulo à posição X desta localização.',
    'To consuma an localização:',
    '  Exit.',
    'To teste with an retângulo and an string:',
    '  Receba a string tal como an cifra binária.',
    '  Receba a string tal qual an cifra hexadecimal.',
    '  Receba a string.',
    '  Receba the usuário.',
    '  Receba a posição X1 deste retângulo.',
    '  Consuma the centro deste retângulo.',
    '  Exit.'
  ].join('\n');
  let cachedMetrics;
  const cached = parseTypeDeclarations(
    source,
    undefined,
    metrics => { cachedMetrics = metrics; }
  );
  const uncached = parseTypeDeclarations(
    source,
    undefined,
    undefined,
    { cacheRoutineArgumentTypes: false }
  );
  const caller = cached.routines.find(routine =>
    routine.name.name.includes('teste')
  );

  assert.deepEqual(cached.routines, uncached.routines);
  assert.deepEqual(cached.diagnostics, uncached.diagnostics);
  assert.deepEqual(getParsedReferences(cached), getParsedReferences(uncached));
  assert.ok(caller);
  assert.equal(caller.calls.length, 6);
  assert.ok(caller.calls.some(call => (call.fieldAccesses?.length ?? 0) > 0));
  assert.ok(caller.calls.some(call =>
    (call.computedFieldAccesses?.length ?? 0) > 0
  ));
  assert.ok(caller.calls.some(call => call.typeReferences?.some(reference =>
    reference.name === 'cifra binária'
  )));
  assert.ok(caller.calls.some(call => call.variableAccesses?.some(access =>
    access.reference.name === 'usuário'
  )));
  assert.ok(caller.localVariables?.some(variable =>
    variable.name.name === 'cifra binária'
  ));
  assert.equal(cached.diagnostics.length, 0, JSON.stringify(cached.diagnostics));
  assert.ok(cachedMetrics.routineResolutionProfile.argumentTypeCache.hits > 0);
});

test('resolves inherited destination fields in arithmetic routine calls', () => {
  const source = [
    'An número is an record.',
    'An altura is uns twips.',
    'An twip is an número.',
    'An caixa is an record with',
    '  An número called coordenada Y1 and',
    '  An número called coordenada Y2.',
    'An TEXTMETRIC is an record with',
    '  An número called tmHeight.',
    'An par de números is an record with',
    '  An número called número X and',
    '  An número called número Y.',
    'An deslocamento de coordenadas is an par de números.',
    'To atribua a altura duma caixa into an altura:',
    '  Exit.',
    'To adicione an número into an segundo número:',
    '  Exit.',
    'To teste an deslocamento de coordenadas called deslocamento and an caixa denominada caixa and an TEXTMETRIC called texto métrico:',
    '  Adicione a altura desta caixa into the número Y deste deslocamento.',
    '  Adicione a tmHeight deste texto métrico into the número Y deste deslocamento.',
    '  Adicione a altura desta caixa minus a tmHeight deste texto métrico divided by 2 into an número.',
    '  Adicione a altura desta caixa minus a tmHeight deste texto métrico divided by 2 into the número Y deste deslocamento.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller.calls[0].target?.name.normalizedName, 'adicione');
  assert.ok(caller.calls[0].fieldAccesses.some(access =>
    access.reference.name === 'número Y'
  ));
});

test('preserves implicit definite article contexts across overload candidates', () => {
  const source = [
    'An número is an record.',
    'An par de números is an record with',
    '  An número called número X and',
    '  An número called número Y.',
    'To multiplique an par de números por an segundo par de números:',
    '  Multiplique the número X deste par de números pelo número X deste segundo par de números.',
    '  Multiplique the número Y deste par de números pelo número Y deste segundo par de números.',
    'To multiplique an número por an segundo número:',
    '  Decodifique $8B8508000000.',
    '  Decodifique $8B00.',
    '  Decodifique $8B9D0C000000.',
    '  Decodifique $F72B.',
    '  Decodifique $8B9D08000000.',
    '  Decodifique $8903.'
  ].join('\n');
  let cachedMetrics;
  const cached = parseTypeDeclarations(
    source,
    undefined,
    metrics => { cachedMetrics = metrics; },
    { preferMostSpecificRoutineCandidates: false }
  );
  const uncached = parseTypeDeclarations(
    source,
    undefined,
    undefined,
    {
      cacheRoutineArgumentTypes: false,
      preferMostSpecificRoutineCandidates: false
    }
  );

  assert.deepEqual(cached.routines, uncached.routines);
  assert.deepEqual(cached.diagnostics, uncached.diagnostics);
  assert.deepEqual(getParsedReferences(cached), getParsedReferences(uncached));
  assert.equal(cached.diagnostics.length, 0);
  assert.ok(cachedMetrics.routineResolutionProfile.argumentTypeCache.hits > 0);
});

test('replays cached undefined inference and ambiguous-field diagnostics once', () => {
  const undefinedSource = [
    'An número is an byte.',
    'To receba an byte:',
    '  Exit.',
    'To receba an número:',
    '  Exit.',
    'To teste:',
    '  Receba the valor ausente.',
    '  Exit.'
  ].join('\n');
  let undefinedMetrics;
  const cachedUndefined = parseTypeDeclarations(
    undefinedSource,
    undefined,
    metrics => { undefinedMetrics = metrics; }
  );
  const uncachedUndefined = parseTypeDeclarations(
    undefinedSource,
    undefined,
    undefined,
    { cacheRoutineArgumentTypes: false }
  );
  assert.deepEqual(cachedUndefined.routines, uncachedUndefined.routines);
  assert.deepEqual(cachedUndefined.diagnostics, uncachedUndefined.diagnostics);
  assert.ok(
    undefinedMetrics.routineResolutionProfile.argumentTypeCache.hits > 0
  );
  assert.equal(cachedUndefined.routines[2].calls[0].target, undefined);

  const ambiguousSource = [
    'An posição is an record with an byte called valor.',
    'An localização is an record with an byte called valor.',
    'An caixa is an record with An posição denominada posição A and An localização denominada posição B.',
    'A caixa global is an caixa.',
    'To receba an byte:',
    '  Exit.',
    'To receba an número:',
    '  Exit.',
    'To teste:',
    '  Receba the valor desta caixa global.',
    '  Exit.'
  ].join('\n');
  const cachedAmbiguous = parseTypeDeclarations(ambiguousSource);
  const uncachedAmbiguous = parseTypeDeclarations(
    ambiguousSource,
    undefined,
    undefined,
    { cacheRoutineArgumentTypes: false }
  );
  const ambiguityDiagnostics = cachedAmbiguous.diagnostics.filter(diagnostic =>
    diagnostic.message.startsWith('Ambiguous structure field access')
  );
  assert.deepEqual(cachedAmbiguous.routines, uncachedAmbiguous.routines);
  assert.deepEqual(cachedAmbiguous.diagnostics, uncachedAmbiguous.diagnostics);
  assert.equal(ambiguityDiagnostics.length, 1);
});

test('reports ambiguity between direct and nested structure fields', () => {
  const source = [
    'An string is an record.',
    'An pessoa is an record with',
    '  An string denominada nome and',
    '  An pai.',
    'An pai is an record with',
    '  An string denominada nome.',
    'The cliente is an pessoa.',
    'into que se faça algo:',
    '  Put "joão" into the nome deste cliente.',
    'into que se atribua an string into an segunda string: retorne.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);

  const ambiguousDiagnostic = parsed.diagnostics.find(diagnostic =>
    diagnostic.message === 'Ambiguous structure field access "nome".'
  );
  assert.ok(ambiguousDiagnostic);
  assert.equal(ambiguousDiagnostic.severity, 'hint');
});

test('chooses the first matching field when ambiguous fields have different types', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An byte is an número.',
        'An string is an record.',
        'An pai is an record with',
        '  An string denominada valor.',
        'An pessoa is an record with',
        '  An byte called valor and',
        '  An pai.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The cliente is an pessoa.'
    },
    {
      name: 'routines.plain',
      text: [
        'To receba an byte:',
        '  Exit.',
        'To receba an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To teste:',
        '  Receba the valor deste cliente.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller?.calls[0];
  const reference = getParsedReferences(documents[3].parsed).find(candidate =>
    candidate.kind === 'field' &&
    !candidate.declaration &&
    candidate.name === 'valor'
  );
  const declaration = reference &&
    index.getDeclaration(documents[3].directory, reference, documents[3].uri);

  assert.ok(caller);
  assert.equal(call?.target?.parameters[0].type.normalizedName, 'byte');
  assert.equal(
    call?.fieldAccesses?.find(access => access.reference.name === 'valor')
      ?.target.type.normalizedName,
    'byte'
  );
  assert.ok(documents[3].parsed.diagnostics.some(diagnostic =>
    diagnostic.message === 'Ambiguous structure field access "valor".'
  ));
  assert.ok(declaration);
  assert.equal(
    sources[0].text.slice(declaration.reference.range.start, declaration.reference.range.end),
    'valor'
  );
  assert.equal(declaration.reference.container, 'pessoa');
});

test('reuses unchanged declaration syntax and rebases all source ranges', () => {
  const source = [
    'An caractere is an byte.',
    'An pessoa is an record with an byte called idade.',
    'The usuário is an pessoa.'
  ].join('\n');
  const previous = parseTypeDeclarations(source);
  const shiftedSource = `\n${source}`;
  const metrics = {};
  const shifted = parseTypeDeclarations(
    shiftedSource,
    undefined,
    value => Object.assign(metrics, value),
    {
      reusableDeclarationRegions: { source, parsed: previous }
    }
  );
  const fullShifted = parseTypeDeclarations(shiftedSource);

  assert.equal(metrics.reusedDeclarationCount, 3);
  assert.deepEqual(shifted.declarations, fullShifted.declarations);
  assert.deepEqual(shifted.globalVariables, fullShifted.globalVariables);
  assert.deepEqual(shifted.diagnostics, fullShifted.diagnostics);
  assert.deepEqual(shifted.regions, fullShifted.regions);
  assert.deepEqual(
    getParsedReferences(shifted),
    getParsedReferences(fullShifted)
  );

  const changedSource = shiftedSource.replace(
    'called idade',
    'called anos'
  );
  const changedMetrics = {};
  const changed = parseTypeDeclarations(
    changedSource,
    undefined,
    value => Object.assign(changedMetrics, value),
    {
      reusableDeclarationRegions: {
        source: shiftedSource,
        parsed: shifted
      }
    }
  );
  const fullChanged = parseTypeDeclarations(changedSource);
  assert.equal(changedMetrics.reusedDeclarationCount, 2);
  assert.deepEqual(changed.declarations, fullChanged.declarations);
  assert.deepEqual(changed.globalVariables, fullChanged.globalVariables);
  assert.deepEqual(changed.diagnostics, fullChanged.diagnostics);
  assert.deepEqual(changed.regions, fullChanged.regions);
});

test.skip('projects parser declaration and routine records into typed syntax nodes', () => {
  const source = [
    'An byte is an byte.',
    'An pessoa is an record with an byte called idade.',
    'An carro is an record.',
    'The texto is an pessoa.',
    'The valor is an byte.',
    'The carro atual is an carro.',
    'into que se conte using an byte called letra:',
    '  Preserve a letra.',
    '  Put 1 plus 2 into an quantidade.',
    '  Write "resultado" into the texto.',
    '  Exit.',
    'into que se conduza an carro called veículo:',
    '  Exit.',
    'To faça algo:',
    '  Conduza the carro atual.',
    '  Loop.',
    '    Empilhe the valor.',
    '  Repeat.',
    '  Call "kernel32.dll" "CloseClipboard".'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const nodes = [...analysis.nodes.values()];
  const hasNode = (kind, property, value) => nodes.some(node =>
    node.kind === kind && node[property] === value
  );

  assert.deepEqual(parsed.diagnostics, []);
  for (const declaration of parsed.declarations) {
    assert.ok(nodes.some(node =>
      ['type-declaration', 'list-declaration'].includes(node.kind) &&
      node.typeDeclaration === declaration
    ));
    for (const field of declaration.fields ?? []) {
      assert.ok(hasNode('field-declaration', 'fieldDeclaration', field));
    }
  }
  for (const declaration of parsed.globalVariables) {
    assert.ok(hasNode(
      'global-variable-declaration',
      'globalVariableDeclaration',
      declaration
    ));
  }
  for (const routine of parsed.routines) {
    assert.ok(hasNode('routine-declaration', 'routineDeclaration', routine));
    for (const parameter of [...routine.parameters, ...routine.alternateParameters.flat()]) {
      assert.ok(nodes.some(node =>
        ['parameter-declaration', 'alternate-parameter'].includes(node.kind) &&
        node.parameterDeclaration === parameter
      ));
    }
    for (const [records, kind, property] of [
      [routine.assignments, 'assignment', 'assignment'],
      [routine.outputs, 'output', 'output'],
      [routine.calls, 'routine-call', 'routineCall'],
      [routine.memoryAllocations, 'memory-allocation', 'memoryAllocation'],
      [routine.memoryDeallocations, 'memory-deallocation', 'memoryDeallocation'],
      [routine.conditionals, 'conditional', 'conditional'],
      [routine.returnStatements, 'return-statement', 'returnStatement'],
      [routine.processes, 'process', 'process'],
      [routine.loopBlocks, 'loop-block', 'routineLoopBlock'],
      [routine.loopInstructions, 'loop-instruction', 'loopInstruction'],
      [
        routine.simpleInstructions,
        undefined,
        'simpleInstruction'
      ]
    ]) {
      for (const record of records) {
        assert.ok(nodes.some(node =>
          (!kind || node.kind === kind) && node[property] === record
        ));
      }
    }
    for (const local of routine.localVariables) {
      assert.ok(hasNode(
        'local-variable-declaration',
        'localVariableDeclaration',
        local
      ));
    }
    if (routine.computedField) {
      assert.ok(hasNode(
        'computed-field-declaration',
        'computedFieldDeclaration',
        routine.computedField
      ));
    }
    for (const statement of routine.statements) {
      assert.ok(nodes.some(node =>
        node.kind === 'statement' &&
        node.range.start === statement.start &&
        node.range.end === statement.end
      ));
    }
  }
});

test('projects base types, pointer targets, and explicit scalar factors distinctly', () => {
  const source = [
    'An byte is an byte.',
    'An caractere is an byte.',
    'An pointer is an record.',
    'An pchar is an pointer into an caractere.',
    'An twip is an byte.',
    'An pixel are 15 twips.',
    'An pessoa is an record with an byte called idade.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const nodes = [...analysis.nodes.values()];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(nodes.filter(node => node.kind === 'base-type-reference').length, 7);
  assert.equal(nodes.filter(node => node.kind === 'pointer-target').length, 1);
  const scalarFactor = nodes.find(node => node.kind === 'scalar-factor');
  assert.equal(source.slice(scalarFactor.range.start, scalarFactor.range.end), '15');
  assert.equal(scalarFactor.scalarFactor, '15');
  assert.ok(nodes.some(node =>
    node.kind === 'field-declaration' &&
    node.fieldDeclaration?.kind === 'named'
  ));
});

test('projects inferred global literal initializers for every supported literal kind', () => {
  const source = [
    'The inteiro is 1.',
    'A fraction is 1/2.',
    'The misto is 1+1/2.',
    'The hexadecimal is $ff.',
    'The texto is "olá".',
    'The vazio is nulo.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    parsed.globalVariables.map(variable => variable.initializer?.kind),
    ['integer', 'fraction', 'mixed', 'hexadecimal', 'string', 'null']
  );
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'global-initializer'
    ).length,
    6
  );
});

test('projects explicit-type global literal initializers', () => {
  const source = [
    'An string is an record.',
    'The nome da pessoa is an string igual a "João".'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const declaration = parsed.globalVariables[0];
  const initializer = [...analysis.nodes.values()].find(node =>
    node.kind === 'global-initializer'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(declaration.type.name, 'string');
  assert.equal(declaration.initializer.kind, 'string');
  assert.equal(declaration.initializer.text, '"João"');
  assert.equal(initializer.globalInitializer, declaration.initializer);
});

test('projects list declarations as a distinct AST kind', () => {
  const source = [
    'An pointer is an record.',
    'An lista estruturada is an record with an byte called valor.',
    'An lista is an pointer into an lista estruturada.',
    'An lista anterior is an lista.',
    'An pessoa is an record.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const listNodes = [...analysis.nodes.values()].filter(node =>
    node.kind === 'list-declaration'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    listNodes.map(node => node.listDeclaration.name.name),
    ['lista', 'lista anterior']
  );
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'type-declaration'
    ).length,
    3
  );
});

test('projects special list fields as typed field accesses and type references', () => {
  const source = [
    'An pointer is an record.',
    'An lista estruturada is an record.',
    'An lista is an pointer into an lista estruturada.',
    'An linha de texto is an record.',
    'The resultado is an linha de texto.',
    'A lista atual is an lista.',
    'into que se teste:',
    '  Put a primeira linha de texto desta lista atual into the resultado.',
    '  Put a última linha de texto desta lista atual into the resultado.',
    '  Put a próxima linha de texto desta lista atual into the resultado.',
    '  Put a linha de texto anterior desta lista atual into the resultado.',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const listFieldNodes = [...analysis.nodes.values()].filter(node =>
    node.kind === 'list-field-access'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    listFieldNodes.map(node => node.listFieldAccess.kind),
    ['first', 'last', 'next', 'previous']
  );
  assert.deepEqual(
    listFieldNodes.map(node =>
      source.slice(
        node.listFieldAccess.elementType.range.start,
        node.listFieldAccess.elementType.range.end
      )
    ),
    ['linha de texto', 'linha de texto', 'linha de texto', 'linha de texto']
  );
  for (const node of listFieldNodes) {
    const typeReference = analysis.findReferenceAt(
      node.listFieldAccess.elementType.range.start,
      'type'
    );
    assert.equal(typeReference.name, 'linha de texto');
    assert.equal(
      analysis.findTypeDefinitionAt(node.listFieldAccess.elementType.range.start),
      'linha de texto'
    );
    assert.ok(analysis.nodes.get(node.parentId).range.start <= node.range.start);
    assert.ok(analysis.nodes.get(node.parentId).range.end >= node.range.end);
  }

  for (const node of listFieldNodes.filter(access =>
    access.listFieldAccess.kind === 'first' ||
    access.listFieldAccess.kind === 'last'
  )) {
    for (
      let offset = node.listFieldAccess.reference.range.start;
      offset < node.listFieldAccess.reference.range.end;
      offset++
    ) {
      const reference = analysis.findReferenceAt(offset);
      assert.equal(reference?.kind, 'type');
      assert.equal(reference.name, node.listFieldAccess.elementType.name);
      assert.equal(
        analysis.findTypeDefinitionAt(offset),
        node.listFieldAccess.elementType.name
      );
      assert.equal(
        analysis.getDeclaration(reference)?.name,
        node.listFieldAccess.elementType.name
      );
      assert.ok(analysis.getDeclarationNodes(reference).length > 0);
    }
  }
});

test.skip('projects explicit and implicit local declarations from assignments', () => {
  const source = [
    'An byte is an byte.',
    'An contagem is an byte.',
    'into que se faça:',
    '  Put 1 into an contagem denominada quantidade.',
    '  Put 2 into an contagem.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const locals = parsed.routines[0].localVariables;

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(locals.length, 2);
  assert.equal(locals[0].name.name, 'quantidade');
  assert.equal(locals[0].implicit, false);
  assert.equal(locals[1].name.name, 'contagem');
  assert.equal(locals[1].implicit, true);
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'local-variable-declaration'
    ).length,
    2
  );
});

test('detects an implicit local after a routine verb and any indefinite article in statements', () => {
  const source = [
    'An string is an record.',
    'To limpe an string:',
    '  Exit.',
    'To teste:',
    '  Limpe an nova string.',
    '  Verifique an segunda string.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const routine = parsed.routines.find(candidate =>
    candidate.name.normalizedName === 'teste'
  );
  const locals = routine.localVariables;

  assert.deepEqual(
    locals.map(local => [local.name.name, local.type.name, local.implicit]),
    [
      ['nova string', 'string', true],
      ['segunda string', 'string', true]
    ]
  );
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'local-variable-declaration' &&
      ['nova string', 'segunda string'].includes(
        node.localVariableDeclaration.name.name
      )
    ).length,
    2
  );
});

test('stops a named local before a chained routine call', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An byte is an byte.',
        'An pointer is an record with 4 bytes.',
        'An caractere inicial is an pointer into an byte.',
        'An caractere final is an pointer into an byte.',
        'An string is an record with an caractere inicial and an caractere final.',
        'An string de caracteres amplos is an string.',
        'An número is an record.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To converta an string into an string de caracteres amplos and anexe the caractere NULL nela:',
        '  Exit.',
        'To anexe the caractere NULL após an string de caracteres amplos:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To exercite using an string:',
        '  Converta a string into an string de caracteres amplos denominada nome amplificado do host and anexe the caractere NULL nela.',
        '  Call "winhttp.dll" "WinHttpConnect" with',
        '    The caractere inicial deste nome amplificado do host [pswzServerName]',
        '  Returning an número.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];
  const wideString = caller.localVariables.find(variable =>
    variable.type.normalizedName === 'string de caracteres amplos'
  );
  const process = caller.processes[0];

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.ok(wideString);
  assert.equal(wideString.name.normalizedName, 'nome amplificado do host');
  assert.ok(process);
  assert.deepEqual(
    process.variableAccesses.map(access => access.reference.normalizedName),
    ['nome amplificado do host']
  );
});

test('ignores routine qualifiers when inferring locals but preserves call matching', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An número de coluna is an número.',
        'An linha de texto is an record.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To calcule (into obter an número de coluna using an linha de texto):',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To teste using an número de coluna:',
        '  Calcule (into obter an número de coluna using an linha de texto).',
        '  Exit.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];
  const call = caller.calls[0];

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.deepEqual(
    caller.localVariables.map(variable => variable.name.normalizedName),
    []
  );
  assert.equal(call.target.name.normalizedName, 'calcule');
  assert.equal(
    call.target.qualifier,
    '(into obter an número de coluna using an linha de texto)'
  );
});

test('preserves useful analysis for incomplete declarations', () => {
  const source = 'An pessoa is an tipo ausente.';
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);

  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message === 'Unknown base type "tipo ausente".'
  ));
  assert.ok([...analysis.nodes.values()].some(node =>
    node.kind === 'parser-diagnostic'
  ));
  assert.equal(analysis.root.range.end, source.length);
});

test('indexes type references, declarations, and document dependencies', () => {
  const { documents, index } = createWorkspace([
    { name: 'types.plain', text: 'An pessoa is an record.' },
    { name: 'variables.plain', text: 'An cliente is an pessoa.' }
  ]);
  const [types, variables] = documents;

  assert.equal(index.documentCount, 2);
  assert.ok(index.getDependencies(variables.uri).has(types.uri));
  assert.ok(index.getDependents(types.uri).has(variables.uri));
  assert.ok(index.getDependencyKinds(variables.uri, types.uri).has('type'));
  assert.equal(
    index.getAffectedDocuments(types.uri).has(variables.uri),
    true
  );
});

test('indexes cross-document type, variable, routine, and field dependencies', () => {
  const { documents, index } = createWorkspace([
    {
      name: 'declarations.plain',
      text: [
        'An string is an record.',
        'An garagem is an record with',
        '  An string denominada cor.',
        'An carro is an record.',
        'The carro atual is an carro.',
        'The cliente is an garagem.',
        'To conduza an carro:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'consumer.plain',
      text: [
        'An esportivo is an carro.',
        'To teste:',
        '  Conduza the carro atual.',
        '  Put "azul" into a cor deste cliente.'
      ].join('\n')
    }
  ]);
  const [declarations, consumer] = documents;
  const kinds = index.getDependencyKinds(consumer.uri, declarations.uri);

  assert.deepEqual(consumer.parsed.diagnostics, []);
  assert.ok(kinds.has('type'));
  assert.ok(kinds.has('variable'));
  assert.ok(kinds.has('routine'));
  assert.ok(kinds.has('field'));
  const fieldReference = consumer.analysis.references.find(reference =>
    reference.kind === 'field' && !reference.declaration
  );
  assert.equal(fieldReference.container, 'garagem');
  assert.ok(index.getReferences(directory, fieldReference).some(candidate =>
    candidate.uri === declarations.uri && candidate.reference.declaration
  ));
  const fieldImpact = index.getAffectedDocumentsForDeclarationChanges(
    declarations.uri,
    directory,
    [{ kind: 'field', normalizedName: 'cor', normalizedContainer: 'garagem' }]
  );
  const variableImpact = index.getAffectedDocumentsForDeclarationChanges(
    declarations.uri,
    directory,
    [{ kind: 'variable', normalizedName: 'carro atual' }]
  );
  const routineImpact = index.getAffectedDocumentsForDeclarationChanges(
    declarations.uri,
    directory,
    [{ kind: 'routine', normalizedName: 'conduza' }]
  );
  assert.ok(fieldImpact.has(consumer.uri));
  assert.ok(variableImpact.has(consumer.uri));
  assert.ok(routineImpact.has(consumer.uri));

  const graph = new DeclarationDependencyGraph(documents);
  const declarationRegions = graph.getRegions(declarations.uri);
  const consumerRegions = graph.getRegions(consumer.uri);
  const carTypeRegion = declarationRegions.find(region =>
    region.region.kind === 'type' &&
    region.region.name === 'carro'
  );
  const consumerTypeRegion = consumerRegions.find(region =>
    region.region.kind === 'type' &&
    region.region.name === 'esportivo'
  );
  const consumerRoutineRegion = consumerRegions.find(region =>
    region.region.kind === 'routine'
  );
  assert.ok(carTypeRegion);
  assert.ok(consumerTypeRegion);
  assert.ok(consumerRoutineRegion);
  assert.ok(graph.edges.some(edge =>
    edge.from.id === consumerTypeRegion.id &&
    edge.to.id === carTypeRegion.id &&
    edge.reference.kind === 'type'
  ));
  const affectedRegions = graph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'field', normalizedName: 'cor', normalizedContainer: 'garagem' }]
  );
  assert.ok(affectedRegions.has(consumerRoutineRegion.id));
});

test('infers a local structure variable from a contracted type in an assignment', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An byte is an byte.',
        'An pointer is an record with 4 bytes.',
        'An endereço de byte is an pointer into an byte.',
        'An caractere is an byte.',
        'An endereço do caractere is an endereço de byte.',
        'An número is an record.',
        'An string is an record.',
        'An URL_COMPONENTS is an record with',
        '  An endereço do caractere called lpszScheme and',
        '  An número called dwSchemeLength.',
        'An nome do protocolo is an string.',
        'An URL simplificada is an record with an nome do protocolo.'
      ].join('\n')
    },
    {
      name: 'conversion.plain',
      text: [
        'To converta an pointer and an número called quantidade de caracteres into an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To teste an URL simplificada:',
        '  Put a magnitude duns URL_COMPONENTS ao dwStructSize destes URL_COMPONENTS.',
        '  Converta the lpszScheme destes URL_COMPONENTS and the dwSchemeLength destes URL_COMPONENTS into the nome do protocolo desta URL simplificada.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];
  const call = caller.calls.find(candidate =>
    candidate.arguments.length === 3
  );

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'url_components' &&
    variable.type.normalizedName === 'url_components'
  ));
  assert.equal(call.target.name.normalizedName, 'converta');
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'the lpszScheme destes URL_COMPONENTS',
      'the dwSchemeLength destes URL_COMPONENTS',
      'the nome do protocolo desta URL simplificada'
    ]
  );
  assert.deepEqual(
    call.fieldAccesses.map(access => access.target.name.name),
    ['lpszScheme', 'dwSchemeLength', 'nome do protocolo']
  );
});

test('resolves workspace computed fields against the current type catalog', () => {
  const types = parseTypeDeclarations([
    'An número is an record.',
    'An twip is an número.',
    'An quantidade de caracteres is uns twips.',
    'An string is an record with',
    '  An caractere inicial and',
    '  An caractere final.',
    'An caractere inicial is an pointer into an byte.',
    'An caractere final is an pointer into an byte.',
    'An pointer is an record with 4 bytes.'
  ].join('\n'));
  const computedField = parseTypeDeclarations([
    'To decide if an número is an segundo número:',
    '  Diga sim.',
    'To ponha an número em an segundo número:',
    '  Exit.',
    'To atribua a quantidade de caracteres duma string into an quantidade de caracteres:',
    '  Exit.'
  ].join('\n'));
  const declaration = computedField.routines.find(routine =>
    routine.computedField?.name.normalizedName === 'quantidade de caracteres'
  );
  assert.ok(declaration);
  assert.equal(declaration.computedField.valueType, undefined);

  const callerSource = [
    'into que se limpe an string:',
    '  Se a quantidade de caracteres desta string for 0, retorne.',
    '  Ponha 0 na quantidade de caracteres desta string.'
  ].join('\n');
  const catalog = {
    declarations: types.declarations,
    globalVariables: [],
    routines: computedField.routines
  };
  const parsed = parseTypeDeclarations(callerSource, catalog);
  const syntax = parseTypeDeclarationSyntax(callerSource);
  const routineRegion = syntax.regions.find(region =>
    region.kind === 'routine' && region.name === 'limpe'
  );
  assert.ok(routineRegion);
  const incremental = resolveRoutineSyntaxRegions(
    callerSource,
    syntax,
    [routineRegion],
    catalog
  );

  assert.deepEqual(
    parsed.diagnostics.filter(diagnostic =>
      diagnostic.message.startsWith('No boolean function found') ||
      diagnostic.message.startsWith('No compatible routine found')
    ),
    []
  );
  assert.deepEqual(incremental.diagnostics, []);
});

test('resolves a computed field whose owner is named by its type', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An string is an record.',
        'An grupo data-hora is an record.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To atribua a string dum grupo data-hora into an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To teste:',
        '  Put a string deste grupo data-hora à string.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.ok(caller.computedFieldAccesses.some(access =>
    access.target.name.normalizedName ===
      'atribua a string dum grupo data-hora' &&
    access.target.computedField?.structureType.normalizedName ===
      'grupo data-hora'
  ));
});

test('resolves a computed field through a compatible nested field type', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An localização is an número.',
        'An caixa is an record.',
        'An elipse is an record with an caixa.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To atribua the centro duma caixa into an localização:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'A figura is an record with an caixa.'
    },
    {
      name: 'caller.plain',
      text: [
        'To teste an elipse and an localização denominada centro localização:',
        '  Put the centro desta elipse into a localização.',
        '  Put the centro desta figura into a localização.'
      ].join('\n')
    }
  ]);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.equal(
    new Set(caller.computedFieldAccesses
      .filter(access => access.reference.name === 'centro')
      .map(access => access.reference.range.start)).size,
    2
  );
  assert.ok(caller.computedFieldAccesses.every(access =>
    access.target.name.normalizedName === 'atribua the centro duma caixa' &&
    access.target.computedField?.structureType.normalizedName === 'caixa'
  ));
});

test('resolves computed fields owned by a global structure variable', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An localização is an número.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: [
        'The mouse is an record with',
        '  An número called botão.',
        'The valor is an localização.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To atribua a localização deste mouse into an localização:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To decide if an localização estiver na caixa:',
        '  Diga sim.',
        'To teste:',
        '  Se a localização deste mouse estiver na caixa, retorne.'
      ].join('\n')
    }
  ];
  const { documents } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.conditionals.length > 0
  );
  const syntax = parseTypeDeclarationSyntax(sources[3].text);
  const callerRegion = syntax.regions.find(region =>
    region.kind === 'routine' &&
    region.range.start === caller?.range.start
  );
  const catalog = {
    declarations: documents.flatMap(document => document.parsed.declarations),
    globalVariables: documents.flatMap(document => document.parsed.globalVariables),
    routines: documents.flatMap(document => document.parsed.routines)
  };
  assert.ok(caller);
  assert.ok(callerRegion);

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.ok(caller.conditionals[0].predicateCall?.computedFieldAccesses?.some(access =>
    access.target.computedField?.globalVariable?.normalizedName === 'mouse'
  ));
  assert.deepEqual(
    resolveRoutineSyntaxRegions(
      sources[3].text,
      syntax,
      [callerRegion],
      catalog
    ).diagnostics,
    []
  );
});

test('resolves nested fields owned by a global structure variable', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An twip is an número.',
        'An coordenada is uns twips.',
        'An par de números is an record with',
        '  An número called número X and',
        '  An número called número Y.',
        'An localização is an par de números with',
        '  An coordenada denominada coordenada X and',
        '  An coordenada denominada coordenada Y.',
        'An caixa is an record with',
        '  An coordenada denominada coordenada X1 and',
        '  An coordenada denominada coordenada Y1 and',
        '  An coordenada denominada coordenada X2 and',
        '  An coordenada denominada coordenada Y2 and',
        '  An localização denominada canto inferior direito.',
        'An altura is an número.',
        'An largura is an número.',
        'An coordenada X1 is an coordenada.',
        'An coordenada Y1 is an coordenada.',
        'An coordenada X2 is an coordenada.',
        'An coordenada Y2 is an coordenada.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: [
        'The tpi is uns twips igual a 1440.',
        'The ppi is uns twips.',
        'A quantidade de twips/pixel is uns twips.',
        'A tela is an record with',
        '  An caixa,',
        '  An altura denominada altura do pixel and',
        '  An largura denominada largura do pixel.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To use an número:',
        '  Exit.',
        'To use an caixa:',
        '  Exit.',
        'To atribua an número:',
        '  Exit.',
        'To subtraia an número desde an par de números:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To teste:',
        '  Call "user32.dll" "GetSystemMetrics" with',
        '    0 [nIndex = SM_CXSCREEN]',
        '    Returning a largura do pixel desta tela.',
        '  Call "user32.dll" "GetSystemMetrics" with',
        '    1 [nIndex = SM_CYSCREEN]',
        '    Returning a altura do pixel desta tela.',
        '  Put the tpi dividided by the ppi à quantidade de twips/pixel.',
        '  Put a largura do pixel desta tela times a quantidade de twips/pixel into an largura.',
        '  Put a altura do pixel desta tela times a quantidade de twips/pixel into an altura.',
        '  Use a caixa desta tela.',
        '  Use a largura do pixel desta tela.',
        '  Use a altura do pixel desta tela.',
        '  Subtraia a quantidade de twips/pixel desde the canto inferior direito desta tela.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const calls = caller?.calls ?? [];
  const references = getParsedReferences(documents[3].parsed).filter(reference =>
    !reference.declaration &&
    [
      'largura do pixel',
      'altura do pixel',
      'quantidade de twips/pixel',
      'tela',
      'caixa',
      'canto inferior direito'
    ].includes(reference.name)
  );

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.ok(calls.some(call =>
    call.target?.name.normalizedName === 'subtraia' &&
    call.fieldAccesses?.some(access =>
      access.reference.name === 'canto inferior direito'
    )
  ));
  for (const [name, expectedCount] of [
    ['largura do pixel', 3],
    ['altura do pixel', 3],
    ['quantidade de twips/pixel', 4],
    ['tela', 8],
    ['caixa', 1],
    ['canto inferior direito', 1]
  ]) {
    const namedReferences = references.filter(reference =>
      reference.name === name
    );
    assert.equal(namedReferences.length, expectedCount);
    const unresolvedReferences = namedReferences.filter(reference =>
      !index.getDeclaration(
        documents[3].directory,
        reference,
        documents[3].uri
      )
    );
    assert.deepEqual(unresolvedReferences, [], `Expected declarations for "${name}".`);
  }
});

test('resolves routine calls when ambiguous nested fields share a type', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An coordenada is an número.',
        'An margem is an número.',
        'An localização is an record with',
        '  An coordenada denominada coordenada X and',
        '  An coordenada denominada coordenada Y.',
        'An caixa is an record with',
        '  An localização denominada canto superior esquerdo and',
        '  An localização denominada canto inferior direito.',
        'An caixa de texto is an record with',
        '  An caixa and',
        '  An margem.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The menor número is an número.'
    },
    {
      name: 'routines.plain',
      text: [
        'To delimite an número into an segundo número and an terceiro número:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To delimite a origem de an caixa de texto and an número:',
        '  Delimite a coordenada X desta caixa de texto into the menor número and a margem desta caixa de texto.',
        '  Delimite a coordenada Y desta caixa de texto into - the número and 0.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'delimite a origem de'
  );
  const calls = caller?.calls.filter(call =>
    call.name.name.toLocaleLowerCase('pt-BR') === 'delimite'
  ) ?? [];
  const references = getParsedReferences(documents[3].parsed).filter(reference =>
    reference.kind === 'routine' &&
    !reference.declaration &&
    sources[3].text.slice(reference.range.start, reference.range.end) === 'Delimite'
  );

  assert.equal(
    documents[3].parsed.diagnostics.filter(diagnostic =>
      diagnostic.message.startsWith('No compatible routine found')
    ).length,
    0
  );
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'delimite'
  ));
  assert.equal(references.length, 2);
  assert.ok(references.every(reference =>
    index.getDeclaration(
      documents[3].directory,
      reference,
      documents[3].uri
    )
  ));
});

test('ignores parameter separators inside string literals', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An string is an record.',
        'An destinatário is an string.',
        'An email is an record with an destinatário.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The texto CRLF is an string.'
    },
    {
      name: 'routines.plain',
      text: [
        'To acrescente an string into an segunda string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To envie using an email and an string denominada temp string:',
        '  Acrescente "Para: " junto with the destinatário deste email junto with the texto CRLF into a temp string.',
        '  Acrescente "Responder-Para: " junto with the destinatário deste email junto with the texto CRLF into a temp string.'
      ].join('\n')
    }
  ];
  const { documents } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'envie using'
  );
  const calls = caller?.calls.filter(call =>
    sources[3].text.slice(call.name.range.start, call.name.range.end)
      .toLocaleLowerCase('pt-BR') === 'acrescente'
  ) ?? [];

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'acrescente' &&
    call.arguments.length === 2
  ));
});

test('resolves explicit atribua routine calls before assignment syntax', () => {
  const source = [
    'An par de números is an record.',
    'An caixa is an record with',
    '  An coordenada denominada coordenada X1,',
    '  An coordenada denominada coordenada Y1,',
    '  An coordenada denominada coordenada X2 and',
    '  An coordenada denominada coordenada Y2.',
    'An localização is an par de números with',
    '  An coordenada denominada coordenada X and',
    '  An coordenada denominada coordenada Y.',
    'An coordenada is uns twips.',
    'An twip is an número.',
    'An número is an record.',
    'into que se faça algo with an coordenada and an segunda coordenada into an localização:',
    '  retorne.',
    'into que se foo the centro duma caixa and an localização:',
    '  faça algo with a coordenada x1 desta caixa and a coordenada x2 desta caixa into a localização.',
    'To atribua an coordenada and an segunda coordenada into an localização:',
    '  retorne.',
    'To atribua a linha de baixo duma caixa into an localização:',
    '  Put a coordenada X1 desta caixa and a coordenada Y2 desta caixa into a localização.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.name.startsWith('foo')
  );
  const computedField = parsed.routines.find(routine => routine.computedField);

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller?.name.normalizedName, 'foo the centro de');
  assert.deepEqual(
    caller?.parameters.map(parameter => parameter.type.normalizedName),
    ['caixa', 'localização']
  );
  assert.equal(caller?.calls[0].target?.name.name, 'faça algo with');
  assert.equal(computedField?.calls[0].target?.name.name, 'atribua');
});

test('resolves computed fields on a list when its plural is also a type name', () => {
  const types = parseTypeDeclarations([
    'An lista is an record.',
    'An string is an record.',
    'Umas listas are an record.',
    'An elemento da stack is an lista with an string.',
    'An número is an record.',
    'An contagem is an número.'
  ].join('\n'));
  const variables = parseTypeDeclarations(
    'A stack is uns elementos das stacks.'
  );
  const source = [
    'To decide if an número is an segundo número:',
    '  Diga sim.',
    'To decide if a stack possui just one coisa sobre it:',
    '  Se a contagem desta stack for 1, diga sim.',
    '  Diga não.',
    'To atribua a contagem dumas listas into an contagem:',
    '  Exit.'
  ].join('\n');
  const catalog = {
    declarations: types.declarations,
    globalVariables: variables.globalVariables,
    routines: []
  };
  const parsed = parseTypeDeclarations(source, catalog);
  const syntax = parseTypeDeclarationSyntax(source);
  const conditionRegion = syntax.regions.find(region =>
    region.kind === 'routine' &&
    source.slice(region.range.start, region.range.end)
      .includes('contagem desta stack')
  );
  assert.ok(conditionRegion);
  const incremental = resolveRoutineSyntaxRegions(
    source,
    syntax,
    [conditionRegion],
    catalog
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'possui just one coisa sobre it'
  );
  assert.ok(caller);

  assert.deepEqual(
    parsed.diagnostics.filter(diagnostic =>
      diagnostic.message.startsWith('No boolean function found')
    ),
    []
  );
  assert.deepEqual(incremental.diagnostics, []);
  assert.deepEqual(
    caller.calls[0].computedFieldAccesses.map(access =>
      access.reference.name
    ),
    ['contagem']
  );
});

test('keeps routine-local dependency edges within their document', () => {
  const source = [
    'An byte is an byte.',
    'into que se calcule using an byte called valor:',
    '  Put the valor plus 2 into the valor.'
  ].join('\n');
  const { documents } = createWorkspace([
    { name: 'first.plain', text: source },
    { name: 'second.plain', text: source }
  ]);
  const graph = new DeclarationDependencyGraph(documents);
  const localVariableEdges = graph.edges.filter(edge =>
    edge.reference.kind === 'variable' &&
    edge.reference.name === 'valor'
  );

  assert.ok(localVariableEdges.length > 0);
  for (const edge of localVariableEdges) {
    assert.equal(edge.from.uri, edge.to.uri);
  }
});

test('tracks ambiguous type aliases and unresolved routine calls conservatively', () => {
  const aliasDocuments = createWorkspace([
    {
      name: 'aliases.plain',
      text: [
        'An coordenada is an record.',
        'An caixa is an record with an nome coordenada.'
      ].join('\n')
    },
    {
      name: 'calls.plain',
      text: [
        'To teste:',
        '  Execute.',
        '  Exit.'
      ].join('\n')
    }
  ]);
  const aliasGraph = new DeclarationDependencyGraph(aliasDocuments.documents);
  const aliasRegion = aliasGraph.nodes.find(node =>
    node.region.kind === 'type' && node.region.name === 'caixa'
  );
  const callRegion = aliasGraph.nodes.find(node =>
    node.region.kind === 'routine' && node.region.name === 'teste'
  );
  assert.ok(aliasRegion);
  assert.ok(callRegion);
  const typeImpact = aliasGraph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'coordenada' }]
  );
  const routineImpact = aliasGraph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'routine', normalizedName: 'execute' }]
  );
  assert.ok(typeImpact.has(aliasRegion.id));
  assert.ok(routineImpact.has(callRegion.id));
  assert.ok(aliasGraph.unresolvedReferenceCount > 0);
});

test('computes conservative impact for added and removed declarations', () => {
  const { documents, index } = createWorkspace([
    { name: 'types.plain', text: 'An pessoa is an record.' },
    { name: 'client.plain', text: 'An cliente is an pessoa.' },
    { name: 'unresolved.plain', text: 'An sessão is an conta ausente.' }
  ]);
  const [types, client, unresolved] = documents;

  const removedTypeImpact = index.getAffectedDocumentsForDeclarationChanges(
    types.uri,
    directory,
    [{ kind: 'type', normalizedName: 'pessoa' }]
  );
  assert.ok(removedTypeImpact.has(client.uri));

  const addedTypeImpact = index.getAffectedDocumentsForDeclarationChanges(
    types.uri,
    directory,
    [{ kind: 'type', normalizedName: 'conta ausente' }]
  );
  assert.ok(addedTypeImpact.has(unresolved.uri));

  const graph = new DeclarationDependencyGraph(documents);
  const unresolvedRegion = graph.getRegions(unresolved.uri).find(region =>
    region.region.kind === 'type'
  );
  const addedTypeRegions = graph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'conta ausente' }]
  );
  assert.ok(graph.unresolvedReferenceCount > 0);
  assert.ok(unresolvedRegion);
  assert.ok(addedTypeRegions.has(unresolvedRegion.id));
});

test('propagates rename impact through resolved and unresolved dependencies', () => {
  const { documents, index } = createWorkspace([
    { name: 'types.plain', text: 'An pessoa is an record.' },
    { name: 'derived.plain', text: 'An cliente is an pessoa.' },
    { name: 'consumer.plain', text: 'An pedido is an cliente.' },
    { name: 'unresolved.plain', text: 'An sessão is an conta ausente.' },
    { name: 'unrelated.plain', text: 'An palavra is an byte.' }
  ]);
  const [types, derived, consumer, unresolved, unrelated] = documents;
  const affected = index.getAffectedDocumentsForDeclarationChanges(
    types.uri,
    directory,
    [
      { kind: 'type', normalizedName: 'pessoa' },
      { kind: 'type', normalizedName: 'conta ausente' }
    ]
  );

  assert.ok(affected.has(types.uri));
  assert.ok(affected.has(derived.uri));
  assert.ok(affected.has(consumer.uri));
  assert.ok(affected.has(unresolved.uri));
  assert.equal(affected.has(unrelated.uri), false);
});

test('tracks unresolved routine, variable, and field names for additions', () => {
  const { documents, index } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An posição is an record.',
        'An retângulo is an record.'
      ].join('\n')
    },
    {
      name: 'consumer.plain',
      text: [
        'into que se faça algo with an retângulo:',
        '  Empilhe the valor ausente.',
        '  Put the diâmetro deste retângulo into an posição.',
        '  Chame a rotina ausente.'
      ].join('\n')
    }
  ]);
  const consumer = documents[1];
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('Unknown variable "valor ausente"')
  ));
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('Unknown structure field access')
  ));
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));

  const addedDeclarationUri = `${directory}/new-declarations.plain`;
  const impacts = [
    { kind: 'variable', normalizedName: 'valor ausente' },
    { kind: 'field', normalizedName: 'diâmetro', normalizedContainer: 'retângulo' },
    { kind: 'routine', normalizedName: 'rotina ausente' }
  ];
  for (const change of impacts) {
    const affected = index.getAffectedDocumentsForDeclarationChanges(
      addedDeclarationUri,
      directory,
      [change]
    );
    assert.ok(affected.has(consumer.uri), `${change.kind} addition should invalidate consumer`);
  }
});

test('diagnoses missing routines with multiword and hyphenated names', () => {
  const parsed = parseTypeDeclarations([
    'into que se execute the programa:',
    '  foo.',
    '  foo bar.',
    '  f-the-the.',
    '  really long function name call with spaces.'
  ].join('\n'));

  assert.deepEqual(
    parsed.diagnostics.map(diagnostic => diagnostic.message),
    [
      'No compatible routine found for "foo".',
      'No compatible routine found for "foo bar".',
      'No compatible routine found for "f-the-the".',
      'No compatible routine found for "really long function name call with spaces".'
    ]
  );
});

test('keeps cyclic base-type dependencies finite and queryable', () => {
  const { documents, index } = createWorkspace([
    { name: 'first.plain', text: 'An primeiro is an segundo.' },
    { name: 'second.plain', text: 'An segundo is an primeiro.' }
  ]);
  const [first, second] = documents;

  assert.ok(index.getDependencies(first.uri).has(second.uri));
  assert.ok(index.getDependencies(second.uri).has(first.uri));
  assert.equal(index.hasDependencyCycle(first.uri), true);
  assert.equal(index.getAffectedDocuments(first.uri).size, 2);
});

test('reports duplicate declarations across documents in one directory', () => {
  const { documents } = createWorkspace([
    { name: 'first.plain', text: 'An pessoa is an record.' },
    { name: 'second.plain', text: 'An pessoa is an record.' }
  ]);
  const duplicates = getWorkspaceDuplicateDeclarations(documents);

  assert.equal(duplicates.size, 1);
  const duplicate = duplicates.get(documents[1].uri);
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0].kind, 'type');
  assert.equal(duplicate[0].name, 'pessoa');
});

test('projects allocation, deallocation, and external process operations', () => {
  const source = [
    'An pointer is an record.',
    'An lista is an pointer into an lista estruturada.',
    'An lista estruturada is an record.',
    'An versículo is an lista.',
    'An imagem is an lista.',
    'A imagem is an imagem.',
    'An catálogo is an lista.',
    'A referência is an catálogo.',
    'into que se libere:',
    '  Destrua a referência.',
    'into que se faça algumas alocações:',
    '  Aloque memória into an versículo.',
    '  Aloque memória into a imagem.',
    'into que se feche a área de transferência:',
    '  Call "user32.dll" "CloseClipboard".'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const nodes = [...analysis.nodes.values()];
  const allocation = nodes.find(node => node.kind === 'memory-allocation');
  const deallocation = nodes.find(node => node.kind === 'memory-deallocation');
  const process = nodes.find(node => node.kind === 'process');

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(allocation?.memoryAllocation);
  assert.ok(deallocation?.memoryDeallocation);
  assert.equal(process?.process.kind, 'external');
  assert.equal(
    allocation.memoryAllocation,
    parsed.routines.flatMap(routine => routine.memoryAllocations)[0]
  );
  assert.equal(
    deallocation.memoryDeallocation,
    parsed.routines.flatMap(routine => routine.memoryDeallocations)[0]
  );
  assert.equal(
    process.process,
    parsed.routines.flatMap(routine => routine.processes)[0]
  );
  for (const operation of [allocation, deallocation, process]) {
    const statement = analysis.nodes.get(operation.parentId);
    assert.equal(statement.kind, 'statement');
    assert.ok(statement.childIds.includes(operation.id));
    assert.ok(statement.range.start <= operation.range.start);
    assert.ok(statement.range.end >= operation.range.end);
  }
});

test('resolves nested pointer fields and deallocates pointer-backed local structures', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An número is an record.',
        'An pointer is an record with 4 bytes.',
        'An hRgn is an pointer.',
        'An localização is an record.',
        'An pointer da localização is an pointer into an localização.',
        'An quantidade de vértices is an número.',
        'An série de vértices conjunto is an record with',
        '  An quantidade de vértices and',
        '  An pointer da localização.',
        'An série de vértices is an pointer into an série de vértices conjunto.',
        'An lista estruturada is an record.',
        'An lista is an pointer into an lista estruturada.',
        'An vértice is an lista.',
        'An polígono is an lista with uns vértices.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To crie an série de vértices using uns vértices:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To crie an hRgn using an polígono:',
        '  Crie an série de vértices using os vértices deste polígono.',
        '  Crie an série de vértices with os vértices deste polígono.',
        '  Call "gdi32.dll" "LPtoDP" with',
        '    The pointer da localização desta série de vértices [lppt] and',
        '    A quantidade de vértices desta série de vértices [c].',
        '  Call "gdi32.dll" "CreatePolygonRgn" with',
        '    The pointer da localização desta série de vértices [*pptl] and',
        '    A quantidade de vértices desta série de vértices [cPoint] and',
        '    2 [iMode = WINDING]',
        '  Returning the hRgn.',
        '  Destrua a série de vértices.'
      ].join('\n')
    }
  ]);
  const parsed = documents[2].parsed;
  const caller = parsed.routines[0];
  const processes = caller.processes;
  const deallocation = caller.memoryDeallocations[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'série de vértices' &&
    variable.type.normalizedName === 'série de vértices'
  ));
  assert.equal(processes.length, 2);
  assert.deepEqual(
    processes.map(process =>
      process.fieldAccesses.map(access => access.target.name.name)
    ),
    [
      ['pointer da localização', 'quantidade de vértices'],
      ['pointer da localização', 'quantidade de vértices']
    ]
  );
  assert.equal(deallocation.type.normalizedName, 'série de vértices');
});

test('resolves expressions in external process arguments', () => {
  const source = [
    'An número is an record.',
    'An string is an record.',
    'An fonte is an record with an número called altura.',
    'A fonte is an fonte.',
    'A mensagem is "olá".',
    'To teste:',
    '  Call "lib.dll" "func" with',
    '   - A altura desta fonte plus 2 minus 1 times 3 divided by 4 and',
    '     A mensagem junto with "!" seguido de "?" and',
    '     - A altura desta fonte.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const process = parsed.routines[0].processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    process.arguments.map(argument => argument.name),
    [
      '- A altura desta fonte plus 2 minus 1 times 3 divided by 4',
      'A mensagem junto with "!" seguido de "?"',
      '- A altura desta fonte'
    ]
  );
  assert.deepEqual(
    process.argumentTypes.map(type => type.name),
    ['fraction', 'string', 'número']
  );
  assert.ok(process.fieldAccesses.some(access =>
    access.target.name.name === 'altura'
  ));
});

test('resolves numeric concatenation as one routine argument', () => {
  const declarations = [
    'An número is an record.',
    'An string is an record.',
    'An relatório is an string.'
  ];
  const conversion = [
    'To atribua an número into an string;',
    'To converta an número into an string:',
    '  Exit.'
  ];
  const reportRoutines = [
    'To produza the relatório de informações using an relatório:',
    '  Exit.',
    'To produza the relatório de informações using an número and an segundo número:',
    '  Produza the relatório de informações using the número seguido de ", " junto with the segundo número.',
    '  Exit.'
  ];
  const parsed = parseTypeDeclarations([
    ...declarations,
    ...conversion,
    ...reportRoutines
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'produza the relatório de informações using' &&
    routine.parameters.length === 2
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'produza the relatório de informações using');
  assert.deepEqual(
    call.target.parameters.map(parameter => parameter.type.normalizedName),
    ['relatório']
  );
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    ['the número seguido de ", " junto with the segundo número']
  );

  const withoutConversion = parseTypeDeclarations([
    ...declarations,
    ...reportRoutines
  ].join('\n'));
  assert.ok(withoutConversion.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('resolves string concatenation with a converted structure field', () => {
  const declarations = [
    'An número is an record.',
    'An caixa is an record.',
    'An caixa de fonte is an caixa.',
    'An definição da fonte is an record with an caixa de fonte.',
    'An string is an record.',
    'An objeto pdf is an record.'
  ];
  const appendRoutine = [
    'To acrescente an string into an objeto pdf:',
    '  Exit.'
  ];
  const conversion = [
    'To converta an caixa into an string:',
    '  Exit.'
  ];
  const callerRoutine = [
    'To teste an definição da fonte and an objeto pdf:',
    '  Acrescente "/FontBBox [" junto with a caixa de fonte desta definição da fonte seguido de "]" into the objeto pdf.'
  ];
  const source = [
    ...declarations,
    ...appendRoutine,
    ...conversion,
    ...callerRoutine
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'acrescente');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    '"/FontBBox [" junto with a caixa de fonte desta definição da fonte seguido de "]"',
    'the objeto pdf'
  ]);
  assert.ok(call?.fieldAccesses?.some(access =>
    access.target.name.name === 'caixa de fonte'
  ));

  const withoutConversion = parseTypeDeclarations([
    ...declarations,
    ...appendRoutine,
    ...callerRoutine
  ].join('\n'));
  assert.ok(withoutConversion.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('resolves unary negative expressions in every routine argument position', () => {
  const source = [
    'An número is an record.',
    'The valor is 1.',
    'To use an número called primeiro and an número called segundo and an número called terceiro:',
    '  Exit.',
    'To teste:',
    '  Use - The valor and The valor and - The valor.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'use');
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    ['- The valor', 'The valor', '- The valor']
  );
});

test('unary signs do not prevent filtering routine candidates by argument type', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An quantidade de twips is uns twips.',
    'Os twips are uns twips.',
    'An byte is an número.',
    'Uns bytes are uns bytes.',
    'To mova an número using uns números: Exit.',
    'To mova an número using uns twips: Exit.',
    'To mova an número using uns bytes: Exit.',
    'To teste:',
    '  Mova 1 using os twips.',
    '  Mova 1 using - os twips.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    value => { metrics = value; }
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const calls = caller?.calls ?? [];
  const profiles = metrics.routineResolutionProfile.slowestCalls;
  const candidatesFor = statement =>
    profiles.find(profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === statement
    )?.candidatesExamined;

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    calls.map(call => call.target?.parameters[1].type.normalizedName),
    ['twips', 'twips']
  );
  assert.equal(
    candidatesFor('Mova 1 using - os twips'),
    candidatesFor('Mova 1 using os twips')
  );
});

test('resolves slash-containing names and slash-separated fractions', () => {
  const source = [
    'An número is an record.',
    'An twip is an número.',
    'An fraction is an número.',
    'A quantidade de twips/pixel is uns twips.',
    'The numerador is an número.',
    'The denominador is an número.',
    'An caixa is an record.',
    'A caixa is an caixa.',
    'A segunda fraction is an fraction.',
    'To ajuste an caixa using an número and an segundo número and an terceiro número and an quarto número:',
    '  Exit.',
    'To use an fraction:',
    '  Exit.',
    'To teste:',
    '  Ajuste a caixa using 0 and a quantidade de twips/pixel and 0 and - a quantidade de twips/pixel.',
    '  Put 3/4 into a segunda fraction.',
    '  Put the numerador / the denominador into a segunda fraction.',
    '  Use 6 divided by 2.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'teste'
  );
  const [call, fractionCall] = caller.calls;

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'ajuste');
  assert.equal(fractionCall.target.name.normalizedName, 'use');
  assert.equal(
    fractionCall.target.parameters[0].type.normalizedName,
    'fraction'
  );
  assert.equal(caller.assignments[0].expression.kind, 'operand');
  assert.equal(caller.assignments[0].expression.text, '3/4');
  assert.equal(caller.assignments[1].expression.operator, '/');
  assert.equal(
    caller.calls[0].arguments[2].name,
    'a quantidade de twips/pixel'
  );
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'a caixa',
      '0',
      'a quantidade de twips/pixel',
      '0',
      '- a quantidade de twips/pixel'
    ]
  );
  assert.ok(call.variableAccesses.some(access =>
    access.reference.name === 'quantidade de twips/pixel'
  ));
});

test('resolves internal function pointers through nested pointer fields', () => {
  const source = [
    'An pointer is an record with 4 bytes.',
    'To finalize an sintetizador de voz:',
    '  Call the Release desta VTable deste sintetizador de voz with the sintetizador de voz.',
    'An sintetizador de voz is an pointer into an objeto sintetizador de voz.',
    'An objeto sintetizador de voz is an record with an identificador VTable called VTable.',
    'An identificador VTable is an pointer into an sintetizador de voz VTable.',
    'An sintetizador de voz VTable is an record with an pointer called Release.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const process = parsed.routines.flatMap(routine => routine.processes)[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(process?.kind, 'internal');
  assert.deepEqual(
    process?.fieldAccesses.map(access => access.target.name.name),
    ['VTable', 'Release']
  );
});

test('resolves function pointers through indented types and nested pointer fields', () => {
  const source = [
    'An pointer is an record.',
    'An IStream is an pointer into an IStream object.',
    'An IStream object is an record with an IStream VTable called VTable.',
    'An IStream VTable is an pointer into an IStream VTable conjunto.',
    '  An IStream VTable conjunto is an record with',
    '    An pointer called Release.',
    'To libere an IStream:',
    '  Call the Release deste VTable deste IStream with the IStream.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const process = parsed.routines.flatMap(routine => routine.processes)[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(process?.kind, 'internal');
  assert.deepEqual(
    process?.fieldAccesses.map(access => access.target.name.name),
    ['VTable', 'Release']
  );
});

test('projects decoded-literal and push instructions as typed statements', () => {
  const source = [
    'An byte não assinado is an byte.',
    'An sequência is an record.',
    'An palavra is an record.',
    'An contagem is an palavra.',
    'An número is an byte não assinado.',
    'The valor is an número.',
    'A sequência is an sequência.',
    'into que se processe:',
    '  Decodifique $ff.',
    '  Empilhe the valor.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const nodes = [...analysis.nodes.values()];

  const decode = nodes.find(node => node.kind === 'decode-instruction');
  const push = nodes.find(node => node.kind === 'push-instruction');

  assert.equal(decode.simpleInstruction.literal.kind, 'hexadecimal');
  assert.equal(decode.simpleInstruction.literal.text, '$ff');
  assert.equal(decode.simpleInstruction.isValid, true);
  assert.equal(push.simpleInstruction.isValid, true);
  assert.equal(push.simpleInstruction.variableAccesses.length, 1);
  const pushedVariable = push.simpleInstruction.variableAccesses[0];
  assert.equal(
    source.slice(pushedVariable.reference.range.start, pushedVariable.reference.range.end),
    'valor'
  );
  assert.ok(analysis.references.some(reference =>
    reference.kind === 'variable' &&
    reference.range.start === pushedVariable.reference.range.start
  ));
  assert.ok(nodes.some(node =>
    node.kind === 'variable-access' &&
    node.variableAccess === pushedVariable
  ));
});

test('preserves structured conditional targets and expression operators', () => {
  const source = [
    'An string is an record.',
    'An subtexto is an string.',
    'The subtexto is an subtexto.',
    'The segmento is an subtexto.',
    'An número is an record.',
    'The valor is an número.',
    'into que se faça algo:',
    '  Se the segmento for igual ao subtexto,',
    '    retorne.',
    '  Put -1 plus +2 into the valor.',
    'into que se determine se an string is igual a an segunda string:',
    '  Diga sim.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const nodes = [...analysis.nodes.values()];
  const condition = nodes.find(node => node.kind === 'condition-expression');
  const conditional = nodes.find(node => node.kind === 'conditional');

  assert.ok(condition?.conditionExpression);
  assert.equal(
    conditional?.conditional,
    parsed.routines.flatMap(routine => routine.conditionals)[0]
  );
  assert.equal(
    condition.conditionExpression.condition.name,
    'the segmento for igual ao subtexto'
  );
  assert.ok(condition.conditionExpression.target);
  assert.equal(
    condition.conditionExpression.predicateCall.target,
    condition.conditionExpression.target
  );
  assert.deepEqual(
    condition.conditionExpression.predicateCall.arguments,
    condition.conditionExpression.arguments
  );
  const parentById = new Map(nodes.map(node => [node.id, node]));
  let ancestor = nodes.find(node =>
    node.kind === 'routine-call' &&
    node.routineCall?.target === condition.conditionExpression.target
  );
  let hasConditionAncestor = false;
  while (ancestor) {
    hasConditionAncestor ||= ancestor.id === condition.id;
    ancestor = ancestor.parentId === undefined
      ? undefined
      : parentById.get(ancestor.parentId);
  }
  assert.equal(hasConditionAncestor, true);
  assert.equal(condition.conditionExpression.arguments.length, 2);
  for (const argument of condition.conditionExpression.arguments) {
    const argumentNodes = nodes.filter(node =>
      node.kind === 'argument' &&
      node.range.start === argument.range.start &&
      node.range.end === argument.range.end
    );
    assert.equal(argumentNodes.length, 1);
    assert.equal(parentById.get(argumentNodes[0].parentId).kind, 'routine-call');
  }

  const binary = nodes.find(node =>
    node.kind === 'binary-expression' && node.expression?.operator === 'plus'
  );
  const unaryOperators = nodes
    .filter(node => node.kind === 'unary-expression')
    .map(node => node.expression.operator);
  assert.ok(binary);
  assert.equal(
    source.slice(
      binary.expression.operatorRange.start,
      binary.expression.operatorRange.end
    ),
    'plus'
  );
  assert.ok(unaryOperators.includes('-'));
  assert.ok(unaryOperators.includes('+'));
  for (const unary of nodes.filter(node =>
    node.kind === 'unary-expression'
  )) {
    assert.equal(
      source.slice(
        unary.expression.operatorRange.start,
        unary.expression.operatorRange.end
      ),
      unary.expression.operator
    );
  }
});

test('preserves every parsed expression operator as an exact AST range', () => {
  const operators = [
    'plus',
    'minus',
    'times',
    'divided by',
    'junto with',
    'seguido de'
  ];
  const source = [
    'The número is an byte.',
    'To calcule:',
    ...operators.map(operator =>
      `  Put 1 ${operator} 2 into the número.`
    ),
    '  Put -1 into the número.',
    '  Put +2 into the número.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const expressions = [...analysis.nodes.values()]
    .filter(node => node.kind === 'binary-expression')
    .map(node => node.expression);
  const unaryExpressions = [...analysis.nodes.values()]
    .filter(node => node.kind === 'unary-expression')
    .map(node => node.expression);

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    expressions.map(expression => [
      expression.operator,
      source.slice(
        expression.operatorRange.start,
        expression.operatorRange.end
      )
    ]),
    operators.map(operator => [operator, operator])
  );
  assert.deepEqual(
    unaryExpressions.map(expression => [
      expression.operator,
      source.slice(
        expression.operatorRange.start,
        expression.operatorRange.end
      )
    ]),
    [['-', '-'], ['+', '+']]
  );
});

test('segments expression operands into source text and resolved references', () => {
  const source = [
    'An byte is an byte.',
    'into que se calcule using an byte called valor:',
    '  Put the valor plus 2 into the valor.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const operandNodes = [...analysis.nodes.values()].filter(node =>
    node.kind === 'expression-operand'
  );
  const operandWithReference = operandNodes.find(node =>
    node.expressionOperandParts?.some(part => part.kind === 'reference')
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(operandWithReference);
  for (const operand of operandNodes) {
    const parts = operand.expressionOperandParts;
    assert.ok(parts);
    assert.equal(
      parts.map(part => part.text).join(''),
      operand.expression.text
    );
    assert.equal(parts[0].range.start, operand.range.start);
    assert.equal(parts.at(-1).range.end, operand.range.end);
    for (const part of parts) {
      assert.equal(
        source.slice(part.range.start, part.range.end),
        part.text
      );
      if (part.kind === 'reference') {
        assert.ok(analysis.getSymbol(part.reference));
      }
    }
  }
});

test('keeps rejected nested conditionals as diagnosed source ranges', () => {
  const source = [
    'To foo:',
    '  Se inexistente,',
    '    Se também inexistente,',
    '      Bar;',
    '    Exit.',
    'To bar:',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const conditionals = [...analysis.nodes.values()].filter(node =>
    node.kind === 'conditional'
  );
  const conditionExpressions = [...analysis.nodes.values()].filter(node =>
    node.kind === 'condition-expression'
  );
  const nestedDiagnostic = [...analysis.nodes.values()].find(node =>
    node.kind === 'parser-diagnostic' &&
    node.parserDiagnostic?.message === 'Conditional blocks cannot be nested.'
  );

  assert.equal(conditionals.length, 1);
  assert.equal(conditionExpressions.length, 1);
  assert.ok(conditionExpressions[0].conditionExpression);
  assert.ok(nestedDiagnostic);
  assert.equal(
    source.slice(
      nestedDiagnostic.range.start,
      nestedDiagnostic.range.end
    ),
    'Se'
  );
});

test.skip('projects explicit loop bodies and nested conditional bodies', () => {
  const source = [
    'An string is an record.',
    'To faça algo:',
    '  Put "antes" into an string denominada antes.',
    '  Loop.',
    '    Put "dentro" into an string denominada dentro.',
    '    Se válido, reitere.',
    '    Pare.',
    '  Repeat.',
    '  Put "depois" into an string denominada depois.',
    'To determine se válido:',
    '  Diga sim.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const routine = parsed.routines[0];
  const routineNode = [...analysis.nodes.values()].find(node =>
    node.kind === 'routine-declaration' &&
    node.routineDeclaration === routine
  );
  const routineBody = analysis.nodes.get(routineNode.childIds.find(childId =>
    analysis.nodes.get(childId).kind === 'routine-body'
  ));
  const loop = [...analysis.nodes.values()].find(node =>
    node.kind === 'loop-block'
  );
  const loopBody = analysis.nodes.get(loop.childIds.find(childId =>
    analysis.nodes.get(childId).kind === 'loop-body'
  ));
  const conditional = [...analysis.nodes.values()].find(node =>
    node.kind === 'conditional'
  );
  const conditionalBody = analysis.nodes.get(
    conditional.childIds.find(childId =>
      analysis.nodes.get(childId).kind === 'conditional-body'
    )
  );
  const statementText = statement => source.slice(
    statement.range.start,
    statement.range.end
  );
  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(routine.loopBlocks.length, 1);
  assert.equal(routine.loopBlocks[0].kind, 'explicit');
  assert.equal(routine.loopBlocks[0].complete, true);
  assert.equal(
    source.slice(
      routine.loopBlocks[0].startInstruction.range.start,
      routine.loopBlocks[0].endInstruction.range.end
    ),
    'Loop.\n    Put "dentro" into an string denominada dentro.\n' +
      '    Se válido, reitere.\n    Pare.\n  Repeat'
  );
  assert.equal(loop.parentId, routineBody.id);
  assert.equal(loopBody.parentId, loop.id);
  assert.equal(conditional.parentId, loopBody.id);
  assert.equal(conditionalBody.parentId, conditional.id);
  assert.ok(loop.childIds
    .map(childId => analysis.nodes.get(childId))
    .some(statement => statement.kind === 'statement' &&
    statementText(statement).startsWith('Loop')
    ));
  assert.ok(conditionalBody.childIds
    .map(childId => analysis.nodes.get(childId))
    .some(statement => statement.kind === 'statement' &&
      statementText(statement) === 'reitere'));
  const outerStatements = routineBody.childIds
    .map(childId => analysis.nodes.get(childId))
    .filter(node => node.kind === 'statement');
  assert.ok(outerStatements.some(statement =>
    statementText(statement).startsWith('Put "antes"')
  ));
  assert.ok(outerStatements.some(statement =>
    statementText(statement).startsWith('Put "depois"')
  ));

  for (const node of analysis.nodes.values()) {
    if (node.parentId === undefined) {
      continue;
    }
    const parent = analysis.nodes.get(node.parentId);
    assert.ok(parent.range.start <= node.range.start);
    assert.ok(parent.range.end >= node.range.end);
  }
});

test('models implicit and incomplete loop bodies without inventing delimiters', () => {
  const implicitSource = [
    'To faça algo:',
    '  Se válido, reitere.',
    '  Put 1 plus 2 into an quantidade.',
    '  Repeat.'
  ].join('\n');
  const implicitParsed = parseTypeDeclarations(implicitSource);
  const implicitAnalysis = getDocumentAnalysis(
    implicitParsed,
    implicitSource.length
  );
  const implicitLoop = [...implicitAnalysis.nodes.values()].find(node =>
    node.kind === 'loop-block'
  );
  const implicitRoutine = implicitParsed.routines[0];

  assert.equal(implicitRoutine.loopBlocks.length, 1);
  assert.equal(implicitRoutine.loopBlocks[0].kind, 'implicit');
  assert.equal(implicitRoutine.loopBlocks[0].complete, true);
  assert.deepEqual(implicitRoutine.loopBlocks[0].range, implicitRoutine.bodyRange);
  assert.ok(implicitLoop);

  const incompleteSource = [
    'To faça algo:',
    '  Loop.',
    '  Put 1 plus 2 into an quantidade.'
  ].join('\n');
  const incompleteParsed = parseTypeDeclarations(incompleteSource);
  const incompleteRoutine = incompleteParsed.routines[0];
  const incompleteAnalysis = getDocumentAnalysis(
    incompleteParsed,
    incompleteSource.length
  );
  const incompleteLoop = [...incompleteAnalysis.nodes.values()].find(node =>
    node.kind === 'loop-block'
  );

  assert.equal(incompleteRoutine.loopBlocks.length, 1);
  assert.equal(incompleteRoutine.loopBlocks[0].kind, 'explicit');
  assert.equal(incompleteRoutine.loopBlocks[0].complete, false);
  assert.equal(
    incompleteRoutine.loopBlocks[0].range.end,
    incompleteRoutine.bodyRange.end
  );
  assert.equal(incompleteLoop.routineLoopBlock.complete, false);
});

test.skip('nests explicit loop blocks and assigns statements to their nearest body', () => {
  const source = [
    'To faça algo:',
    '  Loop.',
    '    Put 1 plus 2 into an quantidade.',
    '    Loop.',
    '      Put 3 plus 4 into an quantidade.',
    '    Repeat.',
    '    Put 5 plus 6 into an quantidade.',
    '  Repeat.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const loops = [...analysis.nodes.values()]
    .filter(node => node.kind === 'loop-block')
    .sort((first, second) => first.range.start - second.range.start);
  const loopBodies = loops.map(loop => analysis.nodes.get(
    loop.childIds.find(childId =>
      analysis.nodes.get(childId).kind === 'loop-body'
    )
  ));
  const routineBody = [...analysis.nodes.values()].find(node =>
    node.kind === 'routine-body'
  );
  const statementText = statement => source.slice(
    statement.range.start,
    statement.range.end
  );
  const statements = body => body.childIds
    .map(childId => analysis.nodes.get(childId))
    .filter(node => node.kind === 'statement');

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(loops.length, 2);
  assert.equal(loops[0].parentId, routineBody.id);
  assert.equal(loopBodies[0].parentId, loops[0].id);
  assert.equal(loops[1].parentId, loopBodies[0].id);
  assert.equal(loopBodies[1].parentId, loops[1].id);
  assert.ok(loops[0].range.start <= loops[1].range.start);
  assert.ok(loops[0].range.end >= loops[1].range.end);
  for (const [index, loop] of loops.entries()) {
    const closingInstruction = loop.childIds
      .map(childId => analysis.nodes.get(childId))
      .find(child => child.kind === 'statement' &&
        statementText(child).startsWith('Repeat'));
    assert.ok(closingInstruction);
    assert.equal(
      statements(loopBodies[index]).includes(closingInstruction),
      false
    );
  }
  assert.ok(loops[1].childIds
    .map(childId => analysis.nodes.get(childId))
    .some(statement => statement.kind === 'statement' &&
      statementText(statement).startsWith('Loop')
  ));
  assert.ok(statements(loopBodies[0]).some(statement =>
    statementText(statement).startsWith('Put 5')
  ));
  assert.ok(statements(loopBodies[1]).some(statement =>
    statementText(statement).startsWith('Put 3')
  ));
  assert.equal(
    statements(loopBodies[0]).some(statement =>
      statementText(statement).startsWith('Put 3')
    ),
    false
  );
});
