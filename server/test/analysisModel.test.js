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

test('builds the position-preserving syntax tree and shared symbol index', () => {
  const source = [
    'An character is an byte.',
    'An person is an record with an byte called age.',
    'The user is an person.',
    'To count using an character called letter:',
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
    'An number is an byte.',
    'An fraction is an record with',
    '  An number called numerator and',
    '  An number called denominator,',
    '  An number called number de cima at the numerator and',
    '  An number called number de baixo at the denominator.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const targetOffset = source.indexOf('numerator', source.indexOf('at'));
  const reference = analysis.findReferenceAt(targetOffset, 'field');

  assert.equal(reference.name, 'numerator');
  assert.equal(reference.container, 'fraction');
  assert.equal(
    analysis.getDeclaration(reference).range.start,
    source.indexOf('numerator')
  );
  assert.ok(analysis.getDeclarationNodes(reference).length > 0);
  assert.ok(analysis.getSymbol(reference));
  assert.deepEqual(parsed.diagnostics, []);

  const misspelledSource = source.replace(
    'at the numerator',
    'at the numerato'
  );
  const misspelled = parseTypeDeclarations(misspelledSource);
  const diagnostic = misspelled.diagnostics.find(entry =>
    entry.message.startsWith('Invalid variant record:')
  );
  assert.match(diagnostic.message, /field "numerato".*structure "fraction".*Did you mean "numerator"/u);
  assert.equal(
    misspelledSource.slice(diagnostic.range.start, diagnostic.range.end),
    'numerato'
  );
});

test('does not count parentheses inside strings when finding routine headers', () => {
  const parsed = parseTypeDeclarations([
    'To start:',
    '  Write "(" into StdOut.',
    'To finalize:',
    '  Exit.'
  ].join('\n'));

  assert.deepEqual(
    parsed.routines.map(routine => routine.name.name),
    ['start', 'finalize']
  );
});

test('does not parse routine headers inside string literals', () => {
  const parsed = parseTypeDeclarations([
    'To display message:',
    '  Write "To decide not: literal" into StdOut.',
    'To finalize:',
    '  Exit.'
  ].join('\n'));

  assert.deepEqual(
    parsed.routines.map(routine => routine.name.name),
    ['display message', 'finalize']
  );
  assert.equal(
    parsed.diagnostics.some(diagnostic =>
      diagnostic.message === '"not" cannot be part of the boolean function header.'
    ),
    false
  );
});

test('does not split conditional statements at semicolons inside strings', () => {
  const source = [
    'To run:',
    '  If the condição is active, foo "parte; restante".',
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

test('rejects the cross-file call with incompatible sibling scalar types', () => {
  const typeSource = [
    'An pointer is an record with 4 bytes.',
    'An first byte is an pointer to an byte.',
    'An last byte is an pointer to an byte.',
    'An string is an record with',
    '  An first byte and',
    '  An last byte.',
    'An byte amount is an count.',
    'An count is an number.',
    'An char amount is some twips.',
    'An twip is an number.',
    'An number is an record.'
  ].join('\n');
  const routineSource = [
    'To put a string\'s char into an char amount:',
    '  Exit.',
    'To point an pointer using an byte amount:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To append an byte at the end of an string:',
    '  Point the string\'s first byte using the string\'s char amount plus 1.'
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

test('accepts the base-type number literal but rejects the numeric expression for the derived scalar', () => {
  const typeSource = [
    'An number is an record.',
    'An count is an number.',
    'An byte amount is an count.',
    'An ABC is an record with an number.',
    'An pointer is an record.',
    'An ABC address is an pointer to an ABC.'
  ].join('\n');
  const routineSource = [
    'To assign an pointer using an byte amount:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To do something:',
    '  Assign an ABC address called original ABC address using 256.',
    '  Assign an ABC address using 256 times a ABC\'s magnitude.'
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

  assert.equal(literalCall.target?.name.normalizedName, 'assign');
  assert.equal(expressionCall.target, undefined);
  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('resolves pointer fields through contracted local variable owners', () => {
  const source = [
    'An number is an record.',
    'An count is an number.',
    'An byte amount is an count.',
    'An byte is an record.',
    'An pointer is an record with 4 bytes.',
    'An first byte is an pointer to an byte.',
    'An last byte is an pointer to an byte.',
    'An string is an record with',
    '  An first byte and',
    '  An last byte.',
    'An trecho is an string.',
    'To point an pointer using an byte amount:',
    '  Exit.',
    'To get an byte amount called char amount:',
    '  Point a trecho\'s first byte using the char amount.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'get'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller.calls[0].target?.name.normalizedName, 'point');
  assert.equal(caller.calls[0].arguments[0].name,
    'a trecho\'s first byte');
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'trecho' &&
    variable.type.normalizedName === 'trecho'
  ));
  assert.ok(caller.calls[0].fieldAccesses?.some(access =>
    access.reference.name === 'first byte'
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
    (_, index) => `An person type${alphabeticName(index)} is an record.`
  ).join('\n');
  const parsed = parseTypeDeclarations(source);

  assert.equal(parsed.declarations.length, count);
  assert.equal(parsed.symbols.entries.length, count + 2);
  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(parsed.declarations[0].name.name, 'person typea');
  assert.equal(
    parsed.declarations.at(-1).name.name,
    `person type${alphabeticName(count - 1)}`
  );

  const withComment = parseTypeDeclarations(
    'An person is an record. [ comentário ]\nThe value is an person.'
  );
  assert.equal(withComment.declarations.length, 1);
  assert.equal(withComment.globalVariables.length, 1);
  assert.deepEqual(withComment.diagnostics, []);
});

test('records region boundaries and reuses unchanged routine checkpoints', () => {
  const source = [
    'An person is an record.',
    'A person is an person.',
    'To first:',
    '  Second.',
    '  Exit.',
    'To second:',
    '  Exit.',
    'To third:',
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
    'To second:\n  Exit.',
    'To second:\n  Break.'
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
    '  Exit.\nTo second:',
    '  Exit.\n\nTo second:'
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
    'An person is an record.',
    'An client is an person.',
    'An word is an byte.'
  ].join('\n');
  const previous = parseTypeDeclarations(source);
  const graph = new DeclarationDependencyGraph([{
    uri,
    directory,
    parsed: previous,
    analysis: getDocumentAnalysis(previous, source.length)
  }]);
  const pessoaRegion = graph.getRegions(uri).find(region =>
    region.region.kind === 'type' && region.region.name === 'person'
  );
  const clientRegion = graph.getRegions(uri).find(region =>
    region.region.kind === 'type' && region.region.name === 'client'
  );
  const wordRegion = graph.getRegions(uri).find(region =>
    region.region.kind === 'type' && region.region.name === 'word'
  );
  assert.ok(pessoaRegion);
  assert.ok(clientRegion);
  assert.ok(wordRegion);
  const affected = graph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'person' }],
    [pessoaRegion.id]
  );
  assert.ok(affected.has(pessoaRegion.id));
  assert.ok(affected.has(clientRegion.id));
  assert.equal(affected.has(wordRegion.id), false);

  const updatedSource = source.replace(
    'An person is an record.',
    'An person is an byte.'
  );
  const syntax = parseTypeDeclarationSyntax(updatedSource);
  const reusableRegionKeys = new Set(
    syntax.regions
      .filter(region => region.kind === 'type' && region.name === 'word')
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

test('verifies routine worklists and falls back when the reused snapshot differs', () => {
  const source = [
    'To first:',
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
    'To target:',
    '  Exit.'
  ].join('\n');
  const library = parseTypeDeclarations(librarySource);
  const workspaceSymbols = {
    declarations: [],
    globalVariables: [],
    routines: library.routines
  };
  const source = [
    'To edit:',
    '  Exit.',
    'To caller:',
    '  Target.',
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
    'To edit:',
    '  Exit.',
    'To target:',
    '  Nil.',
    'To caller:',
    '  Target.',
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
    'An person is an record.',
    'The value is an person.',
    'To check:',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  assert.equal(parsed.regions.length, 3);
  for (const region of parsed.regions) {
    assert.equal(region.complete, true);
    assert.match(region.fingerprint, new RegExp(`^${region.kind}:`));
  }

  const changedSource = source.replace(
    'An person is an record.',
    'An person is an byte.'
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
    `${source}\n[ open comment`
  );
  assert.ok(unclosedComment.regions.every(region => !region.complete));

  const incompleteRoutine = parseTypeDeclarations([
    'To check:',
    '  Exit'
  ].join('\n'));
  assert.equal(incompleteRoutine.regions[0].complete, false);
});

test('keeps trailing predicate phrases significant in alternate routine headers', () => {
  const parsed = parseTypeDeclarations([
    'An number is an record.',
    'To round an number up using the nearest power of two;',
    'To round an number up using the closest power of two;',
    'To round an number up using the power of two:',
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
        'An color is an record.',
        'An very clear color is an color.'
      ].join('\n')
    },
    {
      name: 'Rotinas.plain',
      text: [
        'To pick an very clear color:',
        '  Exit.'
      ].join('\n')
    }
  ]);
  const typeDocument = documents.find(document =>
    document.uri.endsWith('/Tipos.plain')
  );
  const derivedType = typeDocument.parsed.declarations.find(declaration =>
    declaration.name.normalizedName === 'very clear color'
  );
  const offset = derivedType.name.range.start + 2;
  const baseType = findTypeDeclarationBaseAtOffset(typeDocument.parsed, offset);
  const definition = index.getTypeDeclaration(
    directory,
    baseType.normalizedName
  );

  assert.equal(baseType.name, 'color');
  assert.equal(definition?.uri, typeDocument.uri);
  assert.equal(definition?.reference.name, 'color');
});

test('exposes declaration syntax before semantic resolution', () => {
  const source = [
    'An person is an missing type.',
    'To check:',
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
    'An missing type is an record.'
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
    diagnostic.message === 'Unknown base type "missing type".'
  ));
  assert.ok(unresolved.diagnostics.some(diagnostic =>
    diagnostic.message === 'Unknown base type "missing type".'
  ));
  assert.equal(
    resolvedWithWorkspace.diagnostics.some(diagnostic =>
      diagnostic.message === 'Unknown base type "missing type".'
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
  const incompleteSource = 'An person is an missing type.';
  const semanticallyInvalid = parseTypeDeclarations(incompleteSource);
  const syntacticallyCompleteRegion = semanticallyInvalid.regions[0];
  assert.equal(syntacticallyCompleteRegion.syntacticallyComplete, true);
  assert.equal(syntacticallyCompleteRegion.complete, false);
  const parsedSemanticError = parseTypeDeclarationRegion(
    incompleteSource,
    syntacticallyCompleteRegion
  );
  assert.equal(parsedSemanticError.declaration.name.normalizedName, 'person');

  const lexicallyIncompleteSource = `${incompleteSource}\n[ open comment`;
  const syntacticallyIncompleteRegion =
    parseTypeDeclarations(lexicallyIncompleteSource).regions[0];
  assert.throws(
    () => parseTypeDeclarationRegion(
      lexicallyIncompleteSource,
      syntacticallyIncompleteRegion
    ),
    /Cannot parse the syntactically incomplete declaration region/u
  );
});

test('resolves selected routine regions equivalently to the full routine pass', () => {
  const fixtures = [
    {
      name: 'routine-worklist.plain',
      source: [
        'An person is an record.',
        'To first:',
        '  Exit.',
        'To second:',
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
    'To add an byte called value:',
    '  Exit.',
    'To test:',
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
    'To add an byte called value:',
    '  Exit.',
    'To bar:',
    '  Exit.',
    'To test:',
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

test('resolves the type magnitude used as the routine argument', () => {
  const source = [
    'An number is an record.',
    'To add an number called part into an number called total:',
    '  Exit.',
    'To do something with an number:',
    '  Add a byte\'s magnitude into the number.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length > 0);
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.name, 'add');
  assert.equal(call?.arguments[0].name, 'a byte\'s magnitude');
  assert.deepEqual(
    call?.typeReferences?.map(reference => reference.name),
    ['byte']
  );
});

test('resolves possessive field and type-owner accesses', () => {
  const source = [
    'A number is the byte.',
    'A byte is the record.',
    'A person is the record with the number called age.',
    'The person is the person.',
    'To use the number called value:',
    '  Exit.',
    'To run something with the number called unused:',
    "  Use the person's age.",
    "  Use the byte's magnitude."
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
    "To put the byte's magnitude into the number:"
  ].join('\n'));
  const computedField = parsed.routines.find(routine =>
    routine.computedField?.name.normalizedName === 'magnitude'
  )?.computedField;

  assert.equal(computedField?.structureType.normalizedName, 'byte');
  assert.equal(computedField?.globalVariable, undefined);
});

test('resolves contracted address and content operators in routine arguments', () => {
  const source = [
    'An number is an record.',
    'An pointer is an pointer to an number.',
    'An pbyte is an pointer to an byte.',
    'To add an pbyte called endereço into an number called total:',
    '  Exit.',
    'To add an number called value into an number called total:',
    '  Exit.',
    'To use an pbyte:',
    '  Exit.',
    'To use an byte:',
    '  Exit.',
    'To use an number:',
    '  Exit.',
    'To do something with an number:',
    '  Add a byte\'s whereabouts into the number.',
    '  Add a pointer\'s target into the number.',
    '  Use a pbyte\'s target.',
    '  Use a record\'s magnitude.',
    '  Use some bytes\'s magnitude.',
    '  Use some records\'s magnitude.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length === 6);

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.parameters[0].type.name),
    ['pbyte', 'number', 'byte', 'number', 'number', 'number']
  );
  assert.deepEqual(
    caller?.calls.map(call => call.typeReferences?.[0].name),
    ['byte', 'pointer', 'pbyte', 'record', 'bytes', 'records']
  );
});

test('resolves scalar arguments after alternate right-shift predicates', () => {
  const { documents } = createWorkspace([
    {
      name: 'Tipos.plain',
      text: [
        'An number is an record.',
        'An unit is an number.',
        'An bit is an unit.',
        'An color code is an number.'
      ].join('\n')
    },
    {
      name: 'Rotinas.plain',
      text: [
        'To shift an number to the right some bits;',
        'To shift an number some bits to the right:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'test.plain',
      text: [
        'To converta an color code into an number:',
        '  Shift the color code to the right 0 bits.',
        '  Shift the color code to the right 8 bits.'
      ].join('\n')
    }
  ]);
  const parsed = documents.find(document =>
    document.uri.endsWith('/test.plain')
  ).parsed;
  const caller = parsed.routines.find(routine =>
    routine.parameters.some(parameter =>
      parameter.type.normalizedName === 'color code'
    )
  );

  assert.deepEqual(documents.flatMap(document => document.parsed.diagnostics), []);
  assert.deepEqual(
    caller.calls.map(call =>
      call.arguments.map(argument => argument.name)
    ),
    [
      ['the color code', '0 bits'],
      ['the color code', '8 bits']
    ]
  );
  assert.ok(caller.calls.every(call => call.target?.name.normalizedName === 'shift'));
});

test('splits cross-file calls using alternate routine parameter separators', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An unit is an number.',
        'An bit is an unit.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To shift an number some bits into the left;',
        'To shift an number into the left some bits:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test an number called value and some bits called offset count:',
        '  Shift the value into the left [using] the offset count.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.equal(caller.calls[0].target.name.normalizedName, 'shift');
  assert.deepEqual(
    caller.calls[0].arguments.map(argument => argument.name),
    ['the value', 'the offset count']
  );
  assert.deepEqual(
    caller.calls[0].target.parameters.map(parameter => parameter.type.name),
    ['number', 'bits']
  );
});

test('filters routine candidates by argument types without changing separator fallback', () => {
  const source = [
    'An number is an record.',
    'An spot is an record.',
    'An pair is an record.',
    'An picture is an record.',
    'An caixa is an record.',
    'An index is an number.',
    'An twip is an number.',
    'To move an index over an number: Exit.',
    'To move an picture using some twips: Exit.',
    'To move an picture using an pair: Exit.',
    'To move an spot into an pair: Exit.',
    'To move an caixa using an pair: Exit.',
    'To move an spot using some numbers called x and some numbers called y: Exit.',
    'To move an spot using an pair: Exit.',
    'To test with an spot called spot and an pair called pair:',
    '  Move the spot using the pair.',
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
    routine.name.normalizedName === 'test with'
  );
  const call = caller?.calls[0];
  const callProfile = optimizedMetrics.routineResolutionProfile.slowestCalls.find(
    profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === 'Move the spot using the pair'
  );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(call?.target?.parameters[0].type.normalizedName, 'spot');
  assert.equal(call?.target?.parameters[1].type.normalizedName, 'pair');
  assert.equal(callProfile?.candidatesExamined, 2);
  assert.ok(callProfile?.candidatesRejectedByTypeCompatibility);
});

test('filters routine candidates by the first argument when later arguments are expressions', () => {
  const source = [
    'An number is an record.',
    'An string is an record.',
    'An figura is an record.',
    'An color is an record.',
    'To draw an string using an number and an color: Exit.',
    'To draw an figura using an number and an color: Exit.',
    'To draw an figura: Exit.',
    'To test with an string called text and an number called number and an color called color:',
    '  Draw the text using the number plus 1 and the color.',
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
    routine.name.normalizedName === 'test with'
  );
  const profileFor = metrics =>
    metrics.routineResolutionProfile.slowestCalls.find(profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') ===
        'Draw the text using the number plus 1 and the color'
    );

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'string');
  assert.equal(profileFor(optimizedMetrics)?.candidatesExamined, 1);
  assert.equal(profileFor(completeMetrics)?.candidatesExamined, 3);
});

test('filters routine candidates using types resolved from structure fields', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An pair is an record.',
    'An spot is an pair.',
    'An origin is an spot.',
    'An picture is an record.',
    'An text box is an record with an origin called origin.',
    'An difference is an pair.',
    'To move an spot using an pair: Exit.',
    'To move an picture using some twips: Exit.',
    'To move an picture using an pair: Exit.',
    'To move an picture using some numbers called x and some numbers called y: Exit.',
    'To test an text box and an difference:',
    '  Move the origin desta text box using the difference.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    result => { metrics = result; }
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller?.calls[0];
  const callProfile = metrics.routineResolutionProfile.slowestCalls.find(
    profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') ===
        'Move the origin desta text box using the difference'
  );

  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['the origin desta text box', 'the difference']
  );
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['spot', 'pair']
  );
  assert.equal(callProfile?.candidatesExamined, 1);
  assert.ok(
    callProfile?.candidatesRejectedByArgumentCount ||
      callProfile?.candidatesRejectedBySeparatorMismatch
  );
});

test('filters routine candidates using computed and declared field types', () => {
  const source = [
    'An number is an record.',
    'An string is an record.',
    'An picture is an record.',
    'An pixel is an number.',
    'An largura is an number.',
    'An caixa is an record.',
    'An caixa real is an record with an number called largura.',
    'To atribua an number into an largura: Exit.',
    'To atribua an string into an largura: Exit.',
    'To atribua an picture into an largura: Exit.',
    'To put the largura duma caixa into an number: Exit.',
    'To test an caixa and an caixa real:',
    '  Put the largura desta caixa into an largura.',
    '  Put the largura desta caixa real into an largura.',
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
    routine.name.normalizedName === 'test'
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
  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'number');
  assert.equal(
    profileFor(
      optimizedMetrics,
      'Put the largura desta caixa into an largura'
    )?.candidatesExamined,
    1
  );
  assert.equal(
    profileFor(
      optimizedMetrics,
      'Put the largura desta caixa real into an largura'
    )?.candidatesExamined,
    1
  );
  assert.ok(
    (profileFor(
      completeMetrics,
      'Put the largura desta caixa into an largura'
    )?.candidatesExamined ?? 0) > 1
  );
  assert.ok(
    (profileFor(
      completeMetrics,
      'Put the largura desta caixa real into an largura'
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
    'An number is an record.',
    'An twip is an number.',
    'An string is an record.',
    'An subtexto is an string.',
    'An pair is an record.',
    'An picture is an record.',
    'To move an picture using an pair: Exit.',
    'To move an subtexto using an pair: Exit.',
    'To move an subtexto using an number: Exit.',
    'To move an subtexto using some twips: Exit.',
    'To test with an subtexto called subtexto:',
    '  Move the subtexto using 1.',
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
    routine.name.normalizedName === 'test with'
  );
  const call = caller?.calls[0];
  const findCallProfile = metrics =>
    metrics.routineResolutionProfile.slowestCalls.find(profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === 'Move the subtexto using 1'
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

test('does not resolve the plain integer literal to the structure parameter', () => {
  const source = [
    'An pair is an record.',
    'To receba an pair: Exit.',
    'To test:',
    '  Receba 1.',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.equal(caller?.calls[0].target, undefined);
  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('prefers the separator-aligned overload over the scalar-tail fallback', () => {
  const source = [
    'An number is an record.',
    'An caixa is an record.',
    'An twip is an number.',
    'To move some twips: Exit.',
    'To move an caixa into baixo some twips: Exit.',
    'To test with an caixa called caixa:',
    '  Move the caixa into baixo 24 twips.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    value => { metrics = value; }
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test with'
  );
  const call = caller?.calls[0];
  const callProfile = metrics.routineResolutionProfile.slowestCalls.find(
    profile =>
      source.slice(profile.rangeStart, profile.rangeEnd)
        .trim()
        .replace(/\.$/u, '') === 'Move the caixa into baixo 24 twips'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['caixa', 'twips']
  );
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['the caixa', '24 twips']
  );
  assert.equal(callProfile?.candidatesExamined, 1);
});

test('resolves range conditions with numeric arguments from cross-file boolean overloads', () => {
  const { documents } = createWorkspace([
    {
      name: 'Tipos.plain',
      text: [
        'An number is an record.',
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
        'To decide if an byte está entre an number and an segundo number:',
        '  Diga sim.'
      ].join('\n')
    },
    {
      name: 'Rotinas.plain',
      text: [
        'To converta an byte into an query byte:',
        '  If the byte is entre 48 and 57, retorne.',
        '  If the byte is entre 65 and 90, retorne.',
        '  If the byte is entre 97 and 122, retorne.'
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

test('excludes the boolean function qualifier from its condition arguments', () => {
  const source = [
    'An string is an record.',
    'An subtexto is an string.',
    'The subtexto is an subtexto.',
    'The text pesquisado is an string.',
    'To decide if an string is an second string (comparação de caracteres acentuados):',
    '  Diga sim.',
    'To test:',
    '  If the subtexto for the text pesquisado (comparação de caracteres acentuados), retorne.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const conditional = caller.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional.target?.qualifier, '(comparação de caracteres acentuados)');
  assert.deepEqual(
    conditional.conditionArguments.map(argument => argument.name),
    ['the subtexto', 'the text pesquisado']
  );
});

test('resolves boolean conditions with the trailing routine-name suffix', () => {
  const parsed = parseTypeDeclarations([
    'An type is an record.',
    'An string is an record.',
    'To decide if an type pode ser reduzido into an string using the nome do type primitivo:',
    '  Diga sim.',
    'To test an type:',
    '  If the type not puder ser reduzido into "lista" using the nome do type primitivo, retorne.',
    '  Exit.'
  ].join('\n'));
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(predicate?.parameters[1].type.normalizedName, 'string');
  assert.equal(
    predicate?.trailingNameSuffix,
    'using the nome do type primitivo'
  );
  assert.equal(conditional?.target, predicate);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the type', '"lista"']
  );
});

test('resolves boolean conditions with plural partitive arguments', () => {
  const parsed = parseTypeDeclarations([
    'An elemento is an record.',
    'To decide if alguns dentre some elementos are válidos:',
    '  Diga sim.',
    'To test some elementos:',
    '  If alguns dentre os elementos forem válidos, retorne.',
    '  Exit.'
  ].join('\n'));
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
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
    'To decide if an string is an string called outra:',
    '  Diga sim.',
    'To decide if an string está vazia:',
    '  If the string for ",", diga sim.',
    '  Diga not.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'está vazia'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.isBooleanFunction, true);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the string', '","']
  );
});

test('declares locals introduced by indefinite articles in boolean conditions', () => {
  const source = [
    'An sinalizador is an record.',
    'To decide if an sinalizador está ativo:',
    '  Diga sim.',
    'To ative an sinalizador:',
    '  Exit.',
    'To test:',
    '  If an sinalizador is ativo, ative the sinalizador.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const condition = caller?.conditionals[0];
  const localVariable = caller?.localVariables.find(variable =>
    variable.name.normalizedName === 'sinalizador'
  );
  const conditionOffset = source.indexOf('sinalizador is');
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
    'An cursor de text is an posicionamento.',
    'An text box is an record with an cursor de text.',
    'To decide if the cursor de text de an text box está over the última linha reta:',
    '  Diga sim.',
    'To test using an text box:',
    '  If the cursor de text dessa text box is over the última linha reta, retorne.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.conditionals.length > 0
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.name.name, 'está over the última linha reta');
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['text box']
  );
  assert.deepEqual(conditional?.predicateCall?.fieldAccesses ?? [], []);
  assert.deepEqual(
    conditional?.predicateCall?.variableAccesses?.map(access =>
      access.reference.name
    ),
    ['text box']
  );
});

test('infers the local variable from the contracted type in an assignment destination', () => {
  const source = [
    'An number is an record.',
    'An byte is an record.',
    'An pointer is an record with 4 bytes.',
    'An first byte is an pointer to an byte.',
    'An last byte is an pointer to an byte.',
    'An string is an record with an first byte and an last byte.',
    'An subtexto is an string.',
    'A string is an string.',
    'To decide if an pointer is maior do que an segundo pointer:',
    '  Diga sim.',
    'To decide if an string is an second string (comparação de caracteres acentuados):',
    '  Diga sim.',
    'To move an string using an number:',
    '  Exit.',
    'To test (wrapped text box):',
    '  Put the first byte desta string plus 1 ao first byte dum subtexto.',
    '  If the last byte deste subtexto for maior do que the last byte desta string, retorne.',
    '  If the subtexto for the string (comparação de caracteres acentuados), retorne.',
    '  Move the subtexto using 1.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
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
  assert.equal(caller.calls.at(-1).target?.name.normalizedName, 'move');
});

test('resolves all arithmetic operators for pointer and numeric operands', () => {
  const header = [
    'An pointer is an record.',
    'An pbyte is an pointer to an byte.',
    'An pnúmero is an pointer to an number.',
    'An pointer derivado de byte is an pbyte.',
    'An pointer derivado de number is an pnúmero.',
    'An number is an record.',
    'An twip is an number.',
    'An char amount is some twips.',
    'An fraction is an number.',
    'An octeto is an byte.',
    'To use an pointer: Exit.',
    'To use an byte: Exit.',
    'To use an number: Exit.',
    'To use an fraction: Exit.',
    'To test an pointer derivado de byte called pointer de bytes and an pointer derivado de number called pointer de numbers and an octeto called byte and an char amount called number:'
  ];
  const pairs = [
    ['the pointer de bytes', 'the pointer de numbers', 'pointer'],
    ['the pointer de bytes', 'the number', 'pointer'],
    ['the number', 'the pointer de bytes', 'pointer'],
    ['the pointer de bytes', 'the byte', 'pointer'],
    ['the byte', 'the pointer de bytes', 'pointer'],
    ['the byte', 'the number', 'number'],
    ['the number', 'the byte', 'number'],
    ['the byte', 'the byte', 'byte'],
    ['the number', 'the number', 'number']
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
    'An number is an record.',
    'An twip is an number.',
    'An pixel are 15 twips.',
    'An px are 15 twips.',
    'An coordenada is some twips.',
    'An pair is an record with',
    '  An number called number X and',
    '  An number called number Y.',
    'An spot is an pair with',
    '  An coordenada called coordenada X and',
    '  An coordenada called coordenada Y.',
    'To multiplique an pair por an number:',
    '  Exit.',
    'To add an number into an segundo number:',
    '  Exit.',
    'To test an spot called centro and an second spot:',
    '  Multiplique the second spot por 24 px.',
    '  Add the coordenada X deste centro minus 299 pixels into the coordenada X desta second spot.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.name.normalizedName),
    ['multiplique', 'add']
  );
});

test('preserves the scalar quantity type when divided by the unitless number', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An quantidade de twips is some twips.',
    'Os twips are some twips.',
    'To move some twips:',
    '  Exit.',
    'To test:',
    '  Move os twips divided by 8.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'move');
  assert.equal(call.target.parameters[0].type.normalizedName, 'twips');
});

test('preserves the scalar unit when multiplied by the fractional literal', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An largura is some twips.',
    'An char amount is some twips.',
    'An fraction is an record with an number called numerator and an number called denominator.',
    'An caixa is an record.',
    'To pick an number entre an segundo number and an terceiro number:',
    '  Exit.',
    'To put the largura duma caixa into an largura:',
    '  Exit.',
    'To move an caixa perto da left de an second caixa:',
    '  Escolha aleatoriamente an char amount entre 0 and the largura desta caixa times 3/4.',
    '  Escolha aleatoriamente an char amount entre 0 and 3/4 times the largura desta caixa.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'move'
  );
  const calls = caller?.calls ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'pick'
  ));
  assert.deepEqual(calls.map(call => call.arguments.map(argument =>
    argument.name
  )), [
    [
      'char amount',
      '0',
      'the largura desta caixa times 3/4'
    ],
    [
      'char amount',
      '0',
      '3/4 times the largura desta caixa'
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
    'An number is an record.',
    'An twip is an number.',
    'An quantidade de twips is some twips.',
    'An caixa is an record with an number called coordenada X.',
    'To encolha an caixa por some twips:',
    '  Exit.',
    'To test an caixa and some twips:',
    '  Encolha the caixa pelos twips divided by 2.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'encolha');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    'the caixa',
    'twips divided by 2'
  ]);
});

test('splits routine arguments at the typed parameter with no separator word', () => {
  const source = [
    'An number is an record.',
    'An linha reta is an record.',
    'An linha reta horizontal is an linha reta.',
    'An caixa is an record with an number.',
    'An fraction is an record.',
    'To faça an linha reta através de an caixa an fraction no caminho up desde the base;',
    'To imagine an linha reta através de an caixa an fraction no caminho up desde the base:',
    '  Exit.',
    'To test using an linha reta horizontal and an caixa and an fraction:',
    '  Imagine the linha reta horizontal através dessa caixa the fraction no caminho up desde the base.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length > 0);
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.name.normalizedName, 'imagine');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    'the linha reta horizontal',
    'caixa',
    'the fraction'
  ]);
});

test('resolves scalar units passed to numeric structure parameters across files', () => {
  const typeSource = [
    'An number is an record.',
    'An twip is an number.',
    'An pixel are 15 twips.'
  ].join('\n');
  const routineSource = [
    'An caixa is an record.',
    'To encolha an caixa some numbers called twips:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To test with an caixa called caixa:',
    '  Encolha the caixa 1 pixel.',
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
    'the caixa',
    '1 pixel'
  ]);
});

test('resolves preserved original parameter names with the original parameter type', () => {
  const source = [
    'An number is an record.',
    'An ponto osmosiano is an number.',
    'An orientação is some pontos osmosianos.',
    'An deslocamento vertical is an number.',
    'An deslocamento horizontal is an number.',
    'To normalize an orientação:',
    '  Exit.',
    'To get an deslocamento vertical and an deslocamento horizontal using an orientação called orientação:',
    '  Preserve the orientação.',
    '  Normalize the orientação.',
    '  Normalize the orientação original.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'get'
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

test('preserves the shared scalar scale through multiplication and division', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An coordenada is some twips.',
    'An deslocamento horizontal is an number.',
    'A coordenada is an coordenada.',
    'The deslocamento horizontal is an deslocamento horizontal.',
    'Os twips are some twips.',
    'To add an number into an segundo number:',
    '  Exit.',
    'To test:',
    '  Add the deslocamento horizontal times os twips divided by 10000 into the coordenada.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'add');
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'the deslocamento horizontal times os twips divided by 10000',
      'the coordenada'
    ]
  );
});

test('matches trailing suffixes from alternate routine headers', () => {
  const source = [
    'An pointer is an record.',
    'An number is an record.',
    'An count is an number.',
    'An byte amount is an count.',
    'To round an number up using the nearest power of two;',
    'To round an number up using the closest power of two;',
    'To round an number up using the power of two:',
    '  Exit.',
    'To assign an pointer using an byte amount:',
    '  Arredonde the byte amount up using the closest power of two.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.name.name === 'assign');
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(call?.target);
  assert.equal(call.target.name.normalizedName, 'round');
  assert.equal(call.target.parameters[0].type.name, 'number');
  assert.deepEqual(call.arguments.map(argument => argument.name), [
    'the byte amount'
  ]);
});

test('resolves null checks on the computed field owner through pointer overloads', () => {
  const source = [
    'An pointer is an record.',
    'An lista is an pointer to an lista estruturada.',
    'An lista estruturada is an record.',
    'An text box is an lista.',
    'An number is an record.',
    'An malha quadriculada is an record.',
    'To decide if an pointer is an number;',
    'To decide if an pointer is an segundo pointer;',
    'To decide if an number is an segundo number:',
    '  Diga sim.',
    'To atribua the malha quadriculada duma text box into an malha quadriculada:',
    '  If the text box is nil, retorne.'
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
    ['the text box', 'nil']
  );
});

test('keeps contracted division by computed fields inside routine arguments', () => {
  const source = [
    'An number is an record.',
    'An pair is an record with',
    '  An number called number X and',
    '  An number called number Y.',
    'An spot is an pair.',
    'An origin is an spot.',
    'An text box is an record.',
    'An malha quadriculada is an pair.',
    'To put the origin duma text box into an spot: Exit.',
    'To put the malha quadriculada duma text box into an malha quadriculada: Exit.',
    'To atribua an pair into an segundo pair: Exit.',
    'To atualize an text box:',
    '  Put the origin desta text box dividided by the malha quadriculada desta text box into an pair.',
    '  Put the origin desta text box dividided by the malha quadriculada desta text box into an pair.'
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
        'the origin desta text box dividided by the malha quadriculada desta text box',
        'pair'
      ],
      [
        'the origin desta text box dividided by the malha quadriculada desta text box',
        'pair'
      ]
    ]
  );
  for (const call of calls) {
    assert.equal(call.target?.name.normalizedName, 'atribua');
  }
});

test('caches repeated overload argument analysis without changing resolution', () => {
  const source = [
    'An number is an byte.',
    'The value is an byte.',
    'To add an byte:',
    '  Exit.',
    'To add an number:',
    '  Exit.',
    'To test:',
    '  Some the value plus 2.',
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
  assert.equal(call.target.parameters[0].type.name, 'number');
  assert.deepEqual(
    call.variableAccesses.map(access => access.reference.name),
    ['value']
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
    'An number is an byte.',
    'To draw an byte:',
    '  Exit.',
    'To draw and preencha an byte with an number:',
    '  Exit.',
    'To test:',
    '  Draw and preencha 1 with 2.',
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
  assert.equal(call.target.name.name, 'draw and preencha');
  assert.equal(optimizedCallProfile.candidatesExamined, 1);
  assert.equal(completeCallProfile.candidatesExamined, 2);
});

test('falls back to shorter routine names when the most specific match fails', () => {
  const source = [
    'An number is an byte.',
    'To draw an number:',
    '  Exit.',
    'To draw and preencha an byte with an number:',
    '  Exit.',
    'To test:',
    '  Draw and preencha 1.',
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

test('resolves the complete no-argument routine name before similar overloads', () => {
  const source = [
    'An number is an byte.',
    'To draw an byte:',
    '  Exit.',
    'To draw an number:',
    '  Exit.',
    'To draw the Y maiúsculo:',
    '  Exit.',
    'To test:',
    '  Draw the Y maiúsculo.',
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
  assert.equal(optimized.routines[3].calls[0].target.name.name, 'draw the Y maiúsculo');
  assert.equal(
    optimizedMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    1
  );
  assert.equal(
    completeMetrics.routineResolutionProfile.slowestCalls[0].candidatesExamined,
    1
  );
});

test('prefers the complete literal header over the compatible parameter overload', () => {
  const source = [
    'A letter y is an byte.',
    'To do something:',
    '  Draw the letter y.',
    'To draw an byte: retorne.',
    'To draw the letter y: retorne.'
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
  assert.equal(call.target.name.normalizedName, 'draw the letter y');
  assert.equal(call.arguments.length, 0);
});

test('prefers matching trailing routine-name suffixes for scalar calls', () => {
  const source = [
    'An number is an byte.',
    'An unit numérica is an number.',
    'An quadrado are 1440 unidades numéricas.',
    'To draw an byte: Exit.',
    'To draw some quadrados: Exit.',
    'To draw some quadrados diagonal: Exit.',
    'To draw some quadrados na diagonal: Exit.',
    'To test:',
    '  Draw 1 quadrado na diagonal.',
    '  Draw 2 quadrados na diagonal.',
    '  Draw 1/2 quadrado na diagonal.',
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
    'Draw 1 quadrado na diagonal',
    'Draw 2 quadrados na diagonal',
    'Draw 1/2 quadrado na diagonal'
  ]) {
    assert.equal(profileFor(optimizedMetrics, statement).candidatesExamined, 1);
    assert.ok(profileFor(completeMetrics, statement).candidatesExamined > 1);
  }
});

test('filters scalar literal overloads by type before candidate evaluation', () => {
  const source = [
    'An number is an record.',
    'An unit numérica is an number.',
    'An quadrado are 1440 unidades numéricas.',
    'An caixa is an record.',
    'To draw an byte: Exit.',
    'To draw an caixa: Exit.',
    'To draw an number: Exit.',
    'To draw an quadrado: Exit.',
    'To draw some quadrados: Exit.',
    'To draw some quadrados na diagonal: Exit.',
    'To test:',
    '  Draw 1 quadrado.',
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

test('falls back when the matching trailing routine-name suffix has incompatible arguments', () => {
  const source = [
    'An number is an byte.',
    'An unit numérica is an number.',
    'An quadrado are 1440 unidades numéricas.',
    'An string is an record.',
    'To draw some quadrados: Exit.',
    'To draw an string na diagonal: Exit.',
    'To test:',
    '  Draw 1 quadrado na diagonal.',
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
    'An text hexadecimal is an record.',
    'To draw an byte: Exit.',
    'To draw an string: Exit.',
    'To draw an text hexadecimal: Exit.',
    'To test:',
    '  Draw "João".',
    '  Draw $c0de.',
    '  Draw 123.',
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
    ['string', 'text hexadecimal', 'byte']
  );
  assert.ok(optimizedCalls.every(call => call.candidatesExamined === 1));
  assert.ok(completeCalls.every(call => call.candidatesExamined === 3));
  assert.ok(optimizedCalls.every(call =>
    call.candidatesRejectedByTypeCompatibility === 2
  ));
});

test('does not match sibling scalar types when resolving routine overloads', () => {
  const source = [
    'An number is an record.',
    'An luminosidade is an number.',
    'An brilho is an luminosidade.',
    'An percentual is an number.',
    'An color is an record with an luminosidade.',
    'To pick an number entre an segundo number and an terceiro number:',
    '  Exit.',
    'To pick an luminosidade entre an percentual and an segundo percentual:',
    '  Exit.',
    'To pick an color entre an second color and an third color:',
    '  Escolha aleatoriamente the luminosidade desta color entre the luminosidade desta second color and the luminosidade desta third color.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.parameters[0]?.type.normalizedName === 'color' &&
    routine.parameters.length === 3
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.parameters[0].type.normalizedName, 'number');
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['number', 'number', 'number']
  );
});

test('accepts the base-type number literal for the derived scalar but rejects base variables', () => {
  const source = [
    'An number is an record.',
    'An count is an number.',
    'An quantidade is an number.',
    'To duplique an count:',
    '  Exit.',
    'To test:',
    '  Duplique 123.',
    '  Duplique the quantidade.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'count');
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
    'An text hexadecimal is an record.',
    'To combine an string with an byte: Exit.',
    'To combine an byte with an text hexadecimal: Exit.',
    'To combine an string with an text hexadecimal: Exit.',
    'To test:',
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
    ['string', 'text hexadecimal']
  );
  assert.ok(
    optimizedCall.expressionTypeResolutions <
    completeCall.expressionTypeResolutions
  );
});

test('does not treat hexadecimal digits as routine argument separators', () => {
  const parsed = parseTypeDeclarations([
    'An text hexadecimal is an record.',
    'An endereço is an record.',
    'An fragmento is an record.',
    'The endereço is an endereço.',
    'To append an text hexadecimal and an endereço into an fragmento:',
    '  Exit.',
    'To test with an fragmento:',
    '  Acrescente $E8 and the endereço into the fragmento.',
    '  Acrescente $e8 and the endereço into the fragmento.',
    '  Exit.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test with'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.name.normalizedName),
    ['append', 'append']
  );
  assert.deepEqual(
    caller?.calls.map(call => call.arguments.map(argument => argument.name)),
    [
      ['$E8', 'the endereço', 'the fragmento'],
      ['$e8', 'the endereço', 'the fragmento']
    ]
  );
});

test('tries the derived-type overload first and stops after an exact match', () => {
  const source = [
    'An character is an byte.',
    'The x is an character.',
    'To run the programa:',
    '  do something with the x.',
    'To do something with an byte: retorne.',
    'To do something with an character: retorne.'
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
    'character'
  );
  assert.equal(optimizedCall.candidatesExamined, 1);
  assert.equal(completeCall.candidatesExamined, 2);

  const fallbackSource = source.replace(
    'The x is an character.',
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

test('rejects overloads with the different parameter order before resolving them', () => {
  const source = [
    'The x is an byte.',
    'The y is an record.',
    'To do something:',
    '  do something with the x and the y.',
    '  do something with the y and the x.',
    '  do something with the x and y and the y.',
    'To do something with an byte and an record: retorne.',
    'To do something with an record and an byte: retorne.'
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
  assert.equal(profileFor('do something with the x and the y').candidatesExamined, 1);
  assert.equal(profileFor('do something with the y and the x').candidatesExamined, 1);
  assert.equal(profileFor('do something with the x and y and the y').resolved, false);
});

test('replays cached argument effects for expressions, fields, variables, and casts', () => {
  const source = [
    'An cifra binária is an byte.',
    'An cifra hexadecimal is an byte.',
    'An posição is an record.',
    'An spot is an record with An posição called posição X.',
    'An retângulo is an record with An posição called posição X1, An posição called posição X2.',
    'An string is an record.',
    'The user is an string.',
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
    'To put the centro dum retângulo into an spot:',
    '  Put the posição X1 deste retângulo plus the posição X2 deste retângulo à posição X desta spot.',
    'To consuma an spot:',
    '  Exit.',
    'To test with an retângulo and an string:',
    '  Receba the string tal como an cifra binária.',
    '  Receba the string tal qual an cifra hexadecimal.',
    '  Receba the string.',
    '  Receba the user.',
    '  Receba the posição X1 deste retângulo.',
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
    routine.name.name.includes('test')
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
    access.reference.name === 'user'
  )));
  assert.ok(caller.localVariables?.some(variable =>
    variable.name.name === 'cifra binária'
  ));
  assert.equal(cached.diagnostics.length, 0, JSON.stringify(cached.diagnostics));
  assert.ok(cachedMetrics.routineResolutionProfile.argumentTypeCache.hits > 0);
});

test('resolves inherited destination fields in arithmetic routine calls', () => {
  const source = [
    'An number is an record.',
    'An altura is some twips.',
    'An twip is an number.',
    'An caixa is an record with',
    '  An number called coordenada Y1 and',
    '  An number called coordenada Y2.',
    'An TEXTMETRIC is an record with',
    '  An number called tmHeight.',
    'An pair is an record with',
    '  An number called number X and',
    '  An number called number Y.',
    'An deslocamento de coordenadas is an pair.',
    'To atribua the altura duma caixa into an altura:',
    '  Exit.',
    'To add an number into an segundo number:',
    '  Exit.',
    'To test an deslocamento de coordenadas called deslocamento and an caixa called caixa and an TEXTMETRIC called text métrico:',
    '  Add the altura desta caixa into the number Y deste deslocamento.',
    '  Add the tmHeight deste text métrico into the number Y deste deslocamento.',
    '  Add the altura desta caixa minus the tmHeight deste text métrico divided by 2 into an number.',
    '  Add the altura desta caixa minus the tmHeight deste text métrico divided by 2 into the number Y deste deslocamento.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller.calls[0].target?.name.normalizedName, 'add');
  assert.ok(caller.calls[0].fieldAccesses.some(access =>
    access.reference.name === 'number Y'
  ));
});

test('preserves implicit definite article contexts across overload candidates', () => {
  const source = [
    'An number is an record.',
    'An pair is an record with',
    '  An number called number X and',
    '  An number called number Y.',
    'To multiplique an pair por an segundo pair:',
    '  Multiplique the number X deste pair pelo number X deste segundo pair.',
    '  Multiplique the number Y deste pair pelo number Y deste segundo pair.',
    'To multiplique an number por an segundo number:',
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
    'An number is an byte.',
    'To receba an byte:',
    '  Exit.',
    'To receba an number:',
    '  Exit.',
    'To test:',
    '  Receba the value ausente.',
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
    'An posição is an record with an byte called value.',
    'An spot is an record with an byte called value.',
    'An caixa is an record with An posição called posição A and An spot called posição B.',
    'A caixa global is an caixa.',
    'To receba an byte:',
    '  Exit.',
    'To receba an number:',
    '  Exit.',
    'To test:',
    '  Receba the value desta caixa global.',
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
    'An person is an record with',
    '  An string called nome and',
    '  An pai.',
    'An pai is an record with',
    '  An string called nome.',
    'The client is an person.',
    'To do something:',
    '  Put "joão" into the nome deste client.',
    'To atribua an string into an second string: retorne.'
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
        'An number is an record.',
        'An byte is an number.',
        'An string is an record.',
        'An pai is an record with',
        '  An string called value.',
        'An person is an record with',
        '  An byte called value and',
        '  An pai.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The client is an person.'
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
        'To test:',
        '  Receba the value deste client.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller?.calls[0];
  const reference = getParsedReferences(documents[3].parsed).find(candidate =>
    candidate.kind === 'field' &&
    !candidate.declaration &&
    candidate.name === 'value'
  );
  const declaration = reference &&
    index.getDeclaration(documents[3].directory, reference, documents[3].uri);

  assert.ok(caller);
  assert.equal(call?.target?.parameters[0].type.normalizedName, 'byte');
  assert.equal(
    call?.fieldAccesses?.find(access => access.reference.name === 'value')
      ?.target.type.normalizedName,
    'byte'
  );
  assert.ok(documents[3].parsed.diagnostics.some(diagnostic =>
    diagnostic.message === 'Ambiguous structure field access "value".'
  ));
  assert.ok(declaration);
  assert.equal(
    sources[0].text.slice(declaration.reference.range.start, declaration.reference.range.end),
    'value'
  );
  assert.equal(declaration.reference.container, 'person');
});

test('reuses unchanged declaration syntax and rebases all source ranges', () => {
  const source = [
    'An character is an byte.',
    'An person is an record with an byte called age.',
    'The user is an person.'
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
    'called age',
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
    'An person is an record with an byte called age.',
    'An carro is an record.',
    'The text is an person.',
    'The value is an byte.',
    'The carro atual is an carro.',
    'To count using an byte called letter:',
    '  Preserve the letter.',
    '  Put 1 plus 2 into an quantidade.',
    '  Write "resultado" into the text.',
    '  Exit.',
    'To conduza an carro called veículo:',
    '  Exit.',
    'To do something:',
    '  Conduza the carro atual.',
    '  Loop.',
    '    Empilhe the value.',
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
    'An character is an byte.',
    'An pointer is an record.',
    'An pchar is an pointer to an character.',
    'An twip is an byte.',
    'An pixel are 15 twips.',
    'An person is an record with an byte called age.'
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
    'The text is "olá".',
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
    'The nome da person is an string igual the "João".'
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

test('projects list declarations as the distinct AST kind', () => {
  const source = [
    'An pointer is an record.',
    'An lista estruturada is an record with an byte called value.',
    'An lista is an pointer to an lista estruturada.',
    'An lista anterior is an lista.',
    'An person is an record.'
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
    'An lista is an pointer to an lista estruturada.',
    'An linha de text is an record.',
    'The resultado is an linha de text.',
    'A lista atual is an lista.',
    'To test:',
    '  Put the first linha de text desta lista atual into the resultado.',
    '  Put the última linha de text desta lista atual into the resultado.',
    '  Put the próxima linha de text desta lista atual into the resultado.',
    '  Put the linha de text anterior desta lista atual into the resultado.',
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
    ['linha de text', 'linha de text', 'linha de text', 'linha de text']
  );
  for (const node of listFieldNodes) {
    const typeReference = analysis.findReferenceAt(
      node.listFieldAccess.elementType.range.start,
      'type'
    );
    assert.equal(typeReference.name, 'linha de text');
    assert.equal(
      analysis.findTypeDefinitionAt(node.listFieldAccess.elementType.range.start),
      'linha de text'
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
    'An count is an byte.',
    'To faça:',
    '  Put 1 into an count called quantidade.',
    '  Put 2 into an count.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const locals = parsed.routines[0].localVariables;

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(locals.length, 2);
  assert.equal(locals[0].name.name, 'quantidade');
  assert.equal(locals[0].implicit, false);
  assert.equal(locals[1].name.name, 'count');
  assert.equal(locals[1].implicit, true);
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'local-variable-declaration'
    ).length,
    2
  );
});

test('detects an implicit local after the routine verb and any indefinite article in statements', () => {
  const source = [
    'An string is an record.',
    'To limpe an string:',
    '  Exit.',
    'To test:',
    '  Limpe an nova string.',
    '  Verifique an second string.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const routine = parsed.routines.find(candidate =>
    candidate.name.normalizedName === 'test'
  );
  const locals = routine.localVariables;

  assert.deepEqual(
    locals.map(local => [local.name.name, local.type.name, local.implicit]),
    [
      ['nova string', 'string', true],
      ['second string', 'string', true]
    ]
  );
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'local-variable-declaration' &&
      ['nova string', 'second string'].includes(
        node.localVariableDeclaration.name.name
      )
    ).length,
    2
  );
});

test('stops the named local before the chained routine call', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An byte is an byte.',
        'An pointer is an record with 4 bytes.',
        'An first byte is an pointer to an byte.',
        'An last byte is an pointer to an byte.',
        'An string is an record with an first byte and an last byte.',
        'An string de caracteres amplos is an string.',
        'An number is an record.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To converta an string into an string de caracteres amplos and anexe the character NULL nela:',
        '  Exit.',
        'To anexe the character NULL após an string de caracteres amplos:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To exercite using an string:',
        '  Converta the string into an string de caracteres amplos called nome amplificado do host and anexe the character NULL nela.',
        '  Call "winhttp.dll" "WinHttpConnect" with',
        '    The first byte deste nome amplificado do host [pswzServerName]',
        '  Returning an number.'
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
        'An number is an record.',
        'An number de coluna is an number.',
        'An linha de text is an record.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To calcule (into obter an number de coluna using an linha de text):',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test using an number de coluna:',
        '  Calcule (into obter an number de coluna using an linha de text).',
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
    '(into obter an number de coluna using an linha de text)'
  );
});

test('preserves useful analysis for incomplete declarations', () => {
  const source = 'An person is an missing type.';
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);

  assert.ok(parsed.diagnostics.some(diagnostic =>
    diagnostic.message === 'Unknown base type "missing type".'
  ));
  assert.ok([...analysis.nodes.values()].some(node =>
    node.kind === 'parser-diagnostic'
  ));
  assert.equal(analysis.root.range.end, source.length);
});

test('indexes type references, declarations, and document dependencies', () => {
  const { documents, index } = createWorkspace([
    { name: 'types.plain', text: 'An person is an record.' },
    { name: 'variables.plain', text: 'An client is an person.' }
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
        '  An string called color.',
        'An carro is an record.',
        'The carro atual is an carro.',
        'The client is an garagem.',
        'To conduza an carro:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'consumer.plain',
      text: [
        'An esportivo is an carro.',
        'To test:',
        '  Conduza the carro atual.',
        '  Put "azul" into the color deste client.'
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
    [{ kind: 'field', normalizedName: 'color', normalizedContainer: 'garagem' }]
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
    [{ kind: 'field', normalizedName: 'color', normalizedContainer: 'garagem' }]
  );
  assert.ok(affectedRegions.has(consumerRoutineRegion.id));
});

test('infers the local structure variable from the contracted type in an assignment', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An byte is an byte.',
        'An pointer is an record with 4 bytes.',
        'An endereço de byte is an pointer to an byte.',
        'An character is an byte.',
        'An endereço do character is an endereço de byte.',
        'An number is an record.',
        'An string is an record.',
        'An URL_COMPONENTS is an record with',
        '  An endereço do character called lpszScheme and',
        '  An number called dwSchemeLength.',
        'An nome do protocolo is an string.',
        'An URL simplificada is an record with an nome do protocolo.'
      ].join('\n')
    },
    {
      name: 'conversion.plain',
      text: [
        'To converta an pointer and an number called char amount into an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test an URL simplificada:',
        '  Put the magnitude duns URL_COMPONENTS ao dwStructSize destes URL_COMPONENTS.',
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
    'An number is an record.',
    'An twip is an number.',
    'An char amount is some twips.',
    'An string is an record with',
    '  An first byte and',
    '  An last byte.',
    'An first byte is an pointer to an byte.',
    'An last byte is an pointer to an byte.',
    'An pointer is an record with 4 bytes.'
  ].join('\n'));
  const computedField = parseTypeDeclarations([
    'To decide if an number is an segundo number:',
    '  Diga sim.',
    'To ponha an number em an segundo number:',
    '  Exit.',
    'To atribua the char amount duma string into an char amount:',
    '  Exit.'
  ].join('\n'));
  const declaration = computedField.routines.find(routine =>
    routine.computedField?.name.normalizedName === 'char amount'
  );
  assert.ok(declaration);
  assert.equal(declaration.computedField.valueType, undefined);

  const callerSource = [
    'To limpe an string:',
    '  If the char amount desta string for 0, retorne.',
    '  Ponha 0 na char amount desta string.'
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

test('resolves the computed field whose owner is named by its type', () => {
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
        'To atribua the string dum grupo data-hora into an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test:',
        '  Put the string deste grupo data-hora à string.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.ok(caller.computedFieldAccesses.some(access =>
    access.target.name.normalizedName ===
      'atribua the string dum grupo data-hora' &&
    access.target.computedField?.structureType.normalizedName ===
      'grupo data-hora'
  ));
});

test('resolves the computed field through the compatible nested field type', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An spot is an number.',
        'An caixa is an record.',
        'An elipse is an record with an caixa.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To atribua the centro duma caixa into an spot:',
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
        'To test an elipse and an spot called centro spot:',
        '  Put the centro desta elipse into the spot.',
        '  Put the centro desta figura into the spot.'
      ].join('\n')
    }
  ]);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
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

test('resolves computed fields owned by the global structure variable', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An spot is an number.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: [
        'The mouse is an record with',
        '  An number called botão.',
        'The value is an spot.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To atribua the spot deste mouse into an spot:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To decide if an spot is na caixa:',
        '  Diga sim.',
        'To test:',
        '  If the spot deste mouse is na caixa, retorne.'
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

test('resolves nested fields owned by the global structure variable', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An twip is an number.',
        'An coordenada is some twips.',
        'An pair is an record with',
        '  An number called number X and',
        '  An number called number Y.',
        'An spot is an pair with',
        '  An coordenada called coordenada X and',
        '  An coordenada called coordenada Y.',
        'An caixa is an record with',
        '  An coordenada called coordenada X1 and',
        '  An coordenada called coordenada Y1 and',
        '  An coordenada called coordenada X2 and',
        '  An coordenada called coordenada Y2 and',
        '  An spot called canto inferior direito.',
        'An altura is an number.',
        'An largura is an number.',
        'An coordenada X1 is an coordenada.',
        'An coordenada Y1 is an coordenada.',
        'An coordenada X2 is an coordenada.',
        'An coordenada Y2 is an coordenada.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: [
        'The tpi is some twips igual the 1440.',
        'The ppi is some twips.',
        'A quantidade de twips/pixel is some twips.',
        'A tela is an record with',
        '  An caixa,',
        '  An altura called altura do pixel and',
        '  An largura called largura do pixel.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To use an number:',
        '  Exit.',
        'To use an caixa:',
        '  Exit.',
        'To atribua an number:',
        '  Exit.',
        'To subtraia an number desde an pair:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test:',
        '  Call "user32.dll" "GetSystemMetrics" with',
        '    0 [nIndex = SM_CXSCREEN]',
        '    Returning the largura do pixel desta tela.',
        '  Call "user32.dll" "GetSystemMetrics" with',
        '    1 [nIndex = SM_CYSCREEN]',
        '    Returning the altura do pixel desta tela.',
        '  Put the tpi dividided by the ppi à quantidade de twips/pixel.',
        '  Put the largura do pixel desta tela times the quantidade de twips/pixel into an largura.',
        '  Put the altura do pixel desta tela times the quantidade de twips/pixel into an altura.',
        '  Use the caixa desta tela.',
        '  Use the largura do pixel desta tela.',
        '  Use the altura do pixel desta tela.',
        '  Subtraia the quantidade de twips/pixel desde the canto inferior direito desta tela.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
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

test('resolves routine calls when ambiguous nested fields share the type', () => {
  const sources = [
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An coordenada is an number.',
        'An margem is an number.',
        'An spot is an record with',
        '  An coordenada called coordenada X and',
        '  An coordenada called coordenada Y.',
        'An caixa is an record with',
        '  An spot called canto superior esquerdo and',
        '  An spot called canto inferior direito.',
        'An text box is an record with',
        '  An caixa and',
        '  An margem.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The menor number is an number.'
    },
    {
      name: 'routines.plain',
      text: [
        'To delimite an number into an segundo number and an terceiro number:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To delimite the origin de an text box and an number:',
        '  Delimite the coordenada X desta text box into the menor number and the margem desta text box.',
        '  Delimite the coordenada Y desta text box into - the number and 0.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'delimite the origin de'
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
      text: 'The text CRLF is an string.'
    },
    {
      name: 'routines.plain',
      text: [
        'To append an string into an second string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To envie using an email and an string called temp string:',
        '  Acrescente "Para: " junto with the destinatário deste email junto with the text CRLF into the temp string.',
        '  Acrescente "Responder-Para: " junto with the destinatário deste email junto with the text CRLF into the temp string.'
      ].join('\n')
    }
  ];
  const { documents } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'envie using'
  );
  const calls = caller?.calls.filter(call =>
    sources[3].text.slice(call.name.range.start, call.name.range.end)
      .toLocaleLowerCase('pt-BR') === 'append'
  ) ?? [];

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'append' &&
    call.arguments.length === 2
  ));
});

test('resolves explicit atribua routine calls before assignment syntax', () => {
  const source = [
    'An pair is an record.',
    'An caixa is an record with',
    '  An coordenada called coordenada X1,',
    '  An coordenada called coordenada Y1,',
    '  An coordenada called coordenada X2 and',
    '  An coordenada called coordenada Y2.',
    'An spot is an pair with',
    '  An coordenada called coordenada X and',
    '  An coordenada called coordenada Y.',
    'An coordenada is some twips.',
    'An twip is an number.',
    'An number is an record.',
    'To do something with an coordenada and an second coordenada into an spot:',
    '  retorne.',
    'To foo the centro duma caixa and an spot:',
    '  do something with the coordenada x1 desta caixa and the coordenada x2 desta caixa into the spot.',
    'To atribua an coordenada and an second coordenada into an spot:',
    '  retorne.',
    'To atribua the linha de baixo duma caixa into an spot:',
    '  Put the coordenada X1 desta caixa and the coordenada Y2 desta caixa into the spot.'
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
    ['caixa', 'spot']
  );
  assert.equal(caller?.calls[0].target?.name.name, 'do something with');
  assert.equal(computedField?.calls[0].target?.name.name, 'atribua');
});

test('resolves computed fields on the list when its plural is also the type name', () => {
  const types = parseTypeDeclarations([
    'An lista is an record.',
    'An string is an record.',
    'Umas listas are an record.',
    'An elemento da stack is an lista with an string.',
    'An number is an record.',
    'An count is an number.'
  ].join('\n'));
  const variables = parseTypeDeclarations(
    'A stack is some elementos das stacks.'
  );
  const source = [
    'To decide if an number is an segundo number:',
    '  Diga sim.',
    'To decide if the stack possui just one coisa over it:',
    '  If the count desta stack for 1, diga sim.',
    '  Diga not.',
    'To atribua the count dumas listas into an count:',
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
      .includes('count desta stack')
  );
  assert.ok(conditionRegion);
  const incremental = resolveRoutineSyntaxRegions(
    source,
    syntax,
    [conditionRegion],
    catalog
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'possui just one coisa over it'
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
    ['count']
  );
});

test('keeps routine-local dependency edges within their document', () => {
  const source = [
    'An byte is an byte.',
    'To calcule using an byte called value:',
    '  Put the value plus 2 into the value.'
  ].join('\n');
  const { documents } = createWorkspace([
    { name: 'first.plain', text: source },
    { name: 'second.plain', text: source }
  ]);
  const graph = new DeclarationDependencyGraph(documents);
  const localVariableEdges = graph.edges.filter(edge =>
    edge.reference.kind === 'variable' &&
    edge.reference.name === 'value'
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
        'To test:',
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
    node.region.kind === 'routine' && node.region.name === 'test'
  );
  assert.ok(aliasRegion);
  assert.ok(callRegion);
  const typeImpact = aliasGraph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'coordenada' }]
  );
  const routineImpact = aliasGraph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'routine', normalizedName: 'run' }]
  );
  assert.ok(typeImpact.has(aliasRegion.id));
  assert.ok(routineImpact.has(callRegion.id));
  assert.ok(aliasGraph.unresolvedReferenceCount > 0);
});

test('computes conservative impact for added and removed declarations', () => {
  const { documents, index } = createWorkspace([
    { name: 'types.plain', text: 'An person is an record.' },
    { name: 'client.plain', text: 'An client is an person.' },
    { name: 'unresolved.plain', text: 'An sessão is an conta ausente.' }
  ]);
  const [types, client, unresolved] = documents;

  const removedTypeImpact = index.getAffectedDocumentsForDeclarationChanges(
    types.uri,
    directory,
    [{ kind: 'type', normalizedName: 'person' }]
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
    { name: 'types.plain', text: 'An person is an record.' },
    { name: 'derived.plain', text: 'An client is an person.' },
    { name: 'consumer.plain', text: 'An pedido is an client.' },
    { name: 'unresolved.plain', text: 'An sessão is an conta ausente.' },
    { name: 'unrelated.plain', text: 'An word is an byte.' }
  ]);
  const [types, derived, consumer, unresolved, unrelated] = documents;
  const affected = index.getAffectedDocumentsForDeclarationChanges(
    types.uri,
    directory,
    [
      { kind: 'type', normalizedName: 'person' },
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
        'To do something with an retângulo:',
        '  Empilhe the value ausente.',
        '  Put the diâmetro deste retângulo into an posição.',
        '  Chame the rotina ausente.'
      ].join('\n')
    }
  ]);
  const consumer = documents[1];
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('Unknown variable "value ausente"')
  ));
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('Unknown structure field access')
  ));
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));

  const addedDeclarationUri = `${directory}/new-declarations.plain`;
  const impacts = [
    { kind: 'variable', normalizedName: 'value ausente' },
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
    'To run the programa:',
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
    { name: 'first.plain', text: 'An person is an record.' },
    { name: 'second.plain', text: 'An person is an record.' }
  ]);
  const duplicates = getWorkspaceDuplicateDeclarations(documents);

  assert.equal(duplicates.size, 1);
  const duplicate = duplicates.get(documents[1].uri);
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0].kind, 'type');
  assert.equal(duplicate[0].name, 'person');
});

test('projects allocation, deallocation, and external process operations', () => {
  const source = [
    'An pointer is an record.',
    'An lista is an pointer to an lista estruturada.',
    'An lista estruturada is an record.',
    'An versículo is an lista.',
    'An picture is an lista.',
    'A picture is an picture.',
    'An catálogo is an lista.',
    'A referência is an catálogo.',
    'To libere:',
    '  Destrua the referência.',
    'To faça algumas alocações:',
    '  Aloque memória into an versículo.',
    '  Aloque memória into the picture.',
    'To feche the área de transferência:',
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
        'An number is an record.',
        'An pointer is an record with 4 bytes.',
        'An hRgn is an pointer.',
        'An spot is an record.',
        'An pointer da spot is an pointer to an spot.',
        'An quantidade de vértices is an number.',
        'An série de vértices conjunto is an record with',
        '  An quantidade de vértices and',
        '  An pointer da spot.',
        'An série de vértices is an pointer to an série de vértices conjunto.',
        'An lista estruturada is an record.',
        'An lista is an pointer to an lista estruturada.',
        'An vértice is an lista.',
        'An polígono is an lista with some vértices.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To crie an série de vértices using some vértices:',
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
        '    The pointer da spot desta série de vértices [lppt] and',
        '    A quantidade de vértices desta série de vértices [c].',
        '  Call "gdi32.dll" "CreatePolygonRgn" with',
        '    The pointer da spot desta série de vértices [*pptl] and',
        '    A quantidade de vértices desta série de vértices [cPoint] and',
        '    2 [iMode = WINDING]',
        '  Returning the hRgn.',
        '  Destrua the série de vértices.'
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
      ['pointer da spot', 'quantidade de vértices'],
      ['pointer da spot', 'quantidade de vértices']
    ]
  );
  assert.equal(deallocation.type.normalizedName, 'série de vértices');
});

test('resolves expressions in external process arguments', () => {
  const source = [
    'An number is an record.',
    'An string is an record.',
    'An fonte is an record with an number called altura.',
    'A fonte is an fonte.',
    'A message is "olá".',
    'To test:',
    '  Call "lib.dll" "func" with',
    '   - A altura desta fonte plus 2 minus 1 times 3 divided by 4 and',
    '     A message junto with "!" seguido de "?" and',
    '     - A altura desta fonte.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const process = parsed.routines[0].processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    process.arguments.map(argument => argument.name),
    [
      '- A altura desta fonte plus 2 minus 1 times 3 divided by 4',
      'A message junto with "!" seguido de "?"',
      '- A altura desta fonte'
    ]
  );
  assert.deepEqual(
    process.argumentTypes.map(type => type.name),
    ['fraction', 'string', 'number']
  );
  assert.ok(process.fieldAccesses.some(access =>
    access.target.name.name === 'altura'
  ));
});

test('resolves numeric concatenation as one routine argument', () => {
  const declarations = [
    'An number is an record.',
    'An string is an record.',
    'An relatório is an string.'
  ];
  const conversion = [
    'To atribua an number into an string;',
    'To converta an number into an string:',
    '  Exit.'
  ];
  const reportRoutines = [
    'To produza the relatório de informações using an relatório:',
    '  Exit.',
    'To produza the relatório de informações using an number and an segundo number:',
    '  Produza the relatório de informações using the number seguido de ", " junto with the segundo number.',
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
    ['the number seguido de ", " junto with the segundo number']
  );

  const withoutConversion = parseTypeDeclarations([
    ...declarations,
    ...reportRoutines
  ].join('\n'));
  assert.ok(withoutConversion.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));
});

test('resolves string concatenation with the converted structure field', () => {
  const declarations = [
    'An number is an record.',
    'An caixa is an record.',
    'An caixa de fonte is an caixa.',
    'An definição da fonte is an record with an caixa de fonte.',
    'An string is an record.',
    'An objeto pdf is an record.'
  ];
  const appendRoutine = [
    'To append an string into an objeto pdf:',
    '  Exit.'
  ];
  const conversion = [
    'To converta an caixa into an string:',
    '  Exit.'
  ];
  const callerRoutine = [
    'To test an definição da fonte and an objeto pdf:',
    '  Acrescente "/FontBBox [" junto with the caixa de fonte desta definição da fonte seguido de "]" into the objeto pdf.'
  ];
  const source = [
    ...declarations,
    ...appendRoutine,
    ...conversion,
    ...callerRoutine
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'append');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    '"/FontBBox [" junto with the caixa de fonte desta definição da fonte seguido de "]"',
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
    'An number is an record.',
    'The value is 1.',
    'To use an number called primeiro and an number called segundo and an number called terceiro:',
    '  Exit.',
    'To test:',
    '  Use - The value and The value and - The value.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'use');
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    ['- The value', 'The value', '- The value']
  );
});

test('unary signs do not prevent filtering routine candidates by argument type', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An quantidade de twips is some twips.',
    'Os twips are some twips.',
    'An byte is an number.',
    'Uns bytes are some bytes.',
    'To move an number using some numbers: Exit.',
    'To move an number using some twips: Exit.',
    'To move an number using some bytes: Exit.',
    'To test:',
    '  Move 1 using os twips.',
    '  Move 1 using - os twips.',
    '  Exit.'
  ].join('\n');
  let metrics;
  const parsed = parseTypeDeclarations(
    source,
    undefined,
    value => { metrics = value; }
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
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
    candidatesFor('Move 1 using - os twips'),
    candidatesFor('Move 1 using os twips')
  );
});

test('resolves slash-containing names and slash-separated fractions', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An fraction is an number.',
    'A quantidade de twips/pixel is some twips.',
    'The numerator is an number.',
    'The denominator is an number.',
    'An caixa is an record.',
    'A caixa is an caixa.',
    'A second fraction is an fraction.',
    'To ajuste an caixa using an number and an segundo number and an terceiro number and an quarto number:',
    '  Exit.',
    'To use an fraction:',
    '  Exit.',
    'To test:',
    '  Ajuste the caixa using 0 and the quantidade de twips/pixel and 0 and - the quantidade de twips/pixel.',
    '  Put 3/4 into the second fraction.',
    '  Put the numerator / the denominator into the second fraction.',
    '  Use 6 divided by 2.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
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
    'the quantidade de twips/pixel'
  );
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'the caixa',
      '0',
      'the quantidade de twips/pixel',
      '0',
      '- the quantidade de twips/pixel'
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
    'An sintetizador de voz is an pointer to an objeto sintetizador de voz.',
    'An objeto sintetizador de voz is an record with an identificador VTable called VTable.',
    'An identificador VTable is an pointer to an sintetizador de voz VTable.',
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
    'An IStream is an pointer to an IStream object.',
    'An IStream object is an record with an IStream VTable called VTable.',
    'An IStream VTable is an pointer to an IStream VTable conjunto.',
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
    'An byte not assinado is an byte.',
    'An sequência is an record.',
    'An word is an record.',
    'An count is an word.',
    'An number is an byte not assinado.',
    'The value is an number.',
    'A sequência is an sequência.',
    'To processe:',
    '  Decodifique $ff.',
    '  Empilhe the value.'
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
    'value'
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
    'An number is an record.',
    'The value is an number.',
    'To do something:',
    '  If the segmento for igual ao subtexto,',
    '    retorne.',
    '  Put -1 plus +2 into the value.',
    'To determine se an string is igual the an second string:',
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
    'The number is an byte.',
    'To calcule:',
    ...operators.map(operator =>
      `  Put 1 ${operator} 2 into the number.`
    ),
    '  Put -1 into the number.',
    '  Put +2 into the number.'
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
    'To calcule using an byte called value:',
    '  Put the value plus 2 into the value.'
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
    '  If nil,',
    '    If também nil,',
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
    'If'
  );
});

test.skip('projects explicit loop bodies and nested conditional bodies', () => {
  const source = [
    'An string is an record.',
    'To do something:',
    '  Put "antes" into an string called antes.',
    '  Loop.',
    '    Put "dentro" into an string called dentro.',
    '    If válido, reitere.',
    '    Break.',
    '  Repeat.',
    '  Put "depois" into an string called depois.',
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
    'Loop.\n    Put "dentro" into an string called dentro.\n' +
      '    If válido, reitere.\n    Break.\n  Repeat'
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
    'To do something:',
    '  If válido, reitere.',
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
    'To do something:',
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
    'To do something:',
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
