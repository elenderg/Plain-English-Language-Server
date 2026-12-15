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
    '  An number called number of cima at the numerator and',
    '  An number called number of baixo at the denominator.'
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

test('parses has as shorthand for a record with fields', () => {
  const traditional = parseTypeDeclarations([
    'A person is a record with',
    '  A byte called age and',
    '  A byte called rank.'
  ].join('\n'));
  const shorthandSource = [
    'A person has',
    '  A byte called age and',
    '  A byte called rank.'
  ].join('\n');
  const shorthand = parseTypeDeclarations(shorthandSource);
  const declaration = shorthand.declarations[0];
  const analysis = getDocumentAnalysis(shorthand, shorthandSource.length);

  assert.deepEqual(shorthand.diagnostics, []);
  assert.equal(declaration.operator, 'has');
  assert.equal(declaration.baseType.name, 'record');
  assert.deepEqual(
    declaration.fields?.map(field => field.kind === 'named'
      ? [field.type.name, field.name.name]
      : [field.elementType.name, field.name?.name]),
    traditional.declarations[0].fields?.map(field => field.kind === 'named'
      ? [field.type.name, field.name.name]
      : [field.elementType.name, field.name?.name])
  );
  assert.ok(analysis.findReferenceAt(
    shorthandSource.indexOf('age'),
    'field'
  )?.declaration);

  const syntax = parseTypeDeclarationSyntax(shorthandSource);
  const region = syntax.regions.find(candidate => candidate.kind === 'type');
  assert.ok(region);
  const parsedRegion = parseTypeDeclarationRegion(shorthandSource, region);
  assert.deepEqual(parsedRegion.declaration, syntax.declarations[0]);
});

test('parses has as shorthand for global record variables', () => {
  const source = [
    'A number is a record.',
    'A name is a record with an number called first.',
    'The module has an name called name.',
    'To consume a number called value:',
    '  Exit.',
    'To test:',
    '  Consume the module\'s name\'s first.',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const declaration = parsed.globalVariables[0];
  const call = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  )?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(declaration.operator, 'has');
  assert.equal(declaration.type.name, 'record');
  assert.deepEqual(
    declaration.fields?.map(field => field.kind === 'named'
      ? [field.type.name, field.name.name]
      : [field.elementType.name, field.name?.name]),
    [['name', 'name']]
  );
  assert.ok(call?.fieldAccesses?.some(access =>
    access.target.name.normalizedName === 'first'
  ));
});

test('parses indented global record declarations and resolves their fields', () => {
  for (const indentation of ['', ' ', '  ']) {
    const source = [
      `${indentation}A flag is a record.`,
      `${indentation}The compiler has`,
      '  A flag called abort flag.',
      'To decide if a flag is another flag:',
      '  Say yes.',
      'To decide if a flag is set:',
      '  If the flag is yes, say yes.',
      '  Say no.',
      'To test:',
      "  If the compiler's abort flag is set, exit.",
      '  Exit.'
    ].join('\n');
    const parsed = parseTypeDeclarations(source);
    const compiler = parsed.globalVariables.find(variable =>
      variable.name.normalizedName === 'compiler'
    );
    const caller = parsed.routines.find(routine =>
      routine.name.normalizedName === 'test'
    );

    assert.deepEqual(parsed.diagnostics, []);
    assert.ok(parsed.declarations.some(declaration =>
      declaration.name.normalizedName === 'flag'
    ));
    assert.equal(compiler?.fields?.[0]?.name?.name, 'abort flag');
    assert.equal(caller?.conditionals[0]?.target?.name.normalizedName, 'is set');
    assert.ok(caller?.conditionals[0]?.predicateCall?.fieldAccesses?.some(access =>
      access.target.name.normalizedName === 'abort flag'
    ));
  }
});

test('expands another into an other in implicit record field names', () => {
  const source = [
    'A fraction is a record.',
    'A fraction pair is a record with',
    '  A fraction and',
    '  Another fraction.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const fractionPair = parsed.declarations.find(declaration =>
    declaration.name.normalizedName === 'fraction pair'
  );
  const fields = fractionPair?.fields ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    fields.map(field => field.kind === 'named'
      ? [field.type.name, field.name.name]
      : []),
    [['fraction', 'fraction'], ['fraction', 'other fraction']]
  );
  assert.equal(
    source.slice(fields[1].name.range.start, fields[1].name.range.end),
    'Another fraction'
  );
});

test('expands another into an other in routine parameters', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    'To add a byte to another byte:',
    '  Exit.'
  ].join('\n'));
  const routine = parsed.routines.find(declaration =>
    declaration.name.normalizedName === 'add'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    routine?.parameters.map(parameter => [
      parameter.name.name,
      parameter.type.name
    ]),
    [['byte', 'byte'], ['other byte', 'byte']]
  );
});

test('expands another when inferring an implicit local variable', () => {
  const parsed = parseTypeDeclarations([
    'A difference is a record.',
    'A fraction pair is a record.',
    'A box is a record.',
    'To scale a difference given a fraction pair:',
    '  Exit.',
    'To subtract a difference from a difference:',
    '  Exit.',
    'To move a box given a difference:',
    '  Exit.',
    'To test a difference and a fraction pair and a box:',
    '  Put the difference into another difference.',
    '  Scale the other difference given the fraction pair.',
    '  Subtract the difference from the other difference.',
    '  Move the box given the other difference.',
    '  Exit.'
  ].join('\n'));
  const testRoutine = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const otherDifference = testRoutine?.localVariables.find(variable =>
    variable.name.normalizedName === 'other difference'
  );

  assert.ok(otherDifference);
  assert.equal(otherDifference.type.normalizedName, 'difference');
  assert.deepEqual(
    testRoutine?.calls.map(call => call.target?.name.normalizedName),
    ['scale', 'subtract', 'move']
  );
  assert.equal(
    parsed.diagnostics.some(diagnostic =>
      diagnostic.message.includes('Unknown variable "other difference"')
    ),
    false
  );
});

test('allows an initial delimiter word in identifiers and preserves underscores', () => {
  const parsed = parseTypeDeclarations([
    'A In_Addr is a record.',
    'A In Addr is a record.',
    'A Foo In Addr is a record.'
  ].join('\n'));

  assert.deepEqual(
    parsed.diagnostics.map(diagnostic => diagnostic.message),
    ['Reserved word "In" cannot be used in an identifier.']
  );
  assert.deepEqual(
    parsed.declarations.map(declaration => declaration.name.name),
    ['In_Addr', 'In Addr', 'Foo In Addr']
  );
});

test('accepts delimiter words as leading type names and parses them in routine headers', () => {
  const source = [
    'A input is a record.',
    'A twips is a record.',
    'A figure is a record.',
    'A direction is a record.',
    'A string is a record.',
    'A key is a record.',
    'A left click is an input.',
    'A left is some twips.',
    'A left crescent is a figure.',
    'A right crescent is a figure.',
    'A up direction is a direction.',
    'A down direction is a direction.',
    'A above average is a direction.',
    'A after image is a direction.',
    'A times table is a direction.',
    'A wide string is a string.',
    'The end key is a key equal to 35.',
    'A left box is a record.',
    'The left box is a left box.',
    'The twips is some twips.',
    'To decide if a wide string is valid:',
    '  Say yes.',
    'To move a left box left some twips:',
    '  Exit.',
    'To test:',
    '  Move the left box left the twips.',
    '  If a wide string is valid, exit.',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const move = parsed.routines.find(routine =>
    routine.name.normalizedName === 'move'
  );
  const test = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const wideStringLocal = test?.localVariables.find(variable =>
    variable.type.normalizedName === 'wide string'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    parsed.declarations.map(declaration => declaration.name.name),
    [
      'input',
      'twips',
      'figure',
      'direction',
      'string',
      'key',
      'left click',
      'left',
      'left crescent',
      'right crescent',
      'up direction',
      'down direction',
      'above average',
      'after image',
      'times table',
      'wide string',
      'left box'
    ]
  );
  assert.ok(parsed.globalVariables.some(variable =>
    variable.name.name === 'end key'
  ));
  assert.deepEqual(
    move?.parameters.map(parameter => parameter.type.name),
    ['left box', 'twips']
  );
  assert.equal(test?.calls[0].target, move);
  assert.ok(wideStringLocal);
});

test('does not treat a leading delimiter word in later routine parameter types as a name suffix', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A wide string is a string.',
    'To convert a string to a wide string:',
    '  Exit.',
    'To convert a string to a wide string and null terminate:',
    '  Exit.',
    'To null terminate a wide string:',
    '  Exit.',
    'To test a string and a wide string:',
    '  Convert the string to the wide string and null terminate.',
    '  Null terminate the wide string.',
    '  Exit.'
  ].join('\n'));
  const convert = parsed.routines.find(routine =>
    routine.name.normalizedName === 'convert' &&
    routine.trailingNameSuffix === 'and null terminate'
  );
  const nullTerminate = parsed.routines.find(routine =>
    routine.name.normalizedName === 'null terminate'
  );
  const test = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    convert?.parameters.map(parameter => parameter.type.normalizedName),
    ['string', 'wide string']
  );
  assert.deepEqual(
    nullTerminate?.parameters.map(parameter => parameter.type.normalizedName),
    ['wide string']
  );
  assert.deepEqual(
    test?.calls.map(call => call.target?.name.normalizedName),
    ['convert', 'null terminate']
  );
  assert.ok(convert);
});

test('does not reject string literals containing an article before a digit', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A uuid is a record.',
    'A clsid is a uuid.',
    'A iid is a uuid.',
    'To convert a string to a uuid:',
    '  Exit.',
    'To initialize:',
    '  Convert "{96749377-3391-11D2-9EE3-00C04F797396}" [clsid_spvoice] to a clsid.',
    '  Convert "{6C44DF74-72B9-4992-A1EC-EF996E0422D4}" [iid_ispvoice] to an iid.'
  ].join('\n'));
  const initialize = parsed.routines.find(routine =>
    routine.name.normalizedName === 'initialize'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    initialize?.calls.map(call => call.target?.name.normalizedName),
    ['convert', 'convert']
  );
  assert.deepEqual(
    initialize?.calls.map(call =>
      call.localVariables?.map(variable => variable.type.normalizedName)
    ),
    [['clsid'], ['iid']]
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

test('employs a matching routine and diagnoses a missing employed routine', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A hex string is a string.',
    'To attach a hex string to another hex string:',
    '  Employ append a string to another string.',
    'To append a string to another string:',
    '  Exit.',
    'To test:',
    '  Employ missing routine.'
  ].join('\n'));
  const attach = parsed.routines.find(routine =>
    routine.name.normalizedName === 'attach'
  );
  const testRoutine = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const unresolvedDiagnostic = parsed.diagnostics.find(diagnostic =>
    diagnostic.message.includes('missing routine')
  );

  assert.equal(attach?.calls[0]?.target?.name.normalizedName, 'append');
  assert.ok(unresolvedDiagnostic);
  assert.equal(
    parsed.diagnostics.some(diagnostic =>
      diagnostic.message.includes('employ append a string')
    ),
    false
  );
  assert.equal(
    parsed.diagnostics.some(diagnostic =>
      diagnostic.message.includes('Employ missing routine')
    ),
    false
  );
  assert.equal(testRoutine?.calls.length, 0);
});

test('resolves a negative contracted condition against its positive boolean function', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A number is a record.',
    'A box is a record.',
    'A pointer is a record.',
    'A thing record is a record.',
    'A thing is a pointer to a thing record.',
    'A choice is a thing with a string called name and a box.',
    'To decide if a pointer can be found:',
    '  Say yes.',
    'To test given a choice:',
    '  If the choice can\'t be found, exit.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test given'
  );
  const condition = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(condition?.predicateCall?.target?.name.normalizedName, 'can be found');
  assert.equal(condition?.predicateCall?.arguments[0].normalizedName, 'the choice');
});

test('resolves positive and negative existential conditions without parameters', () => {
  const parsed = parseTypeDeclarations([
    'A text is a record.',
    'To decide if there is text on the windows clipboard:',
    '  Say yes.',
    'To handle paste given a text:',
    '  If there is text on the windows clipboard, exit.',
    '  If there is not text on the windows clipboard, exit.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'handle paste given'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller?.conditionals.length, 2);
  assert.ok(caller?.conditionals.every(condition =>
    condition.target?.name.normalizedName === 'is text on the windows clipboard'
  ));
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

test('points a generic pointer to a compatible routine', () => {
  const parsed = parseTypeDeclarations([
    'A pointer is a record.',
    'A process is a record.',
    'A process pointer is a pointer to a process.',
    'To compatibly wait for a process pointer:',
    '  Exit.',
    'To start:',
    '  Point a pointer to routine wait for a process pointer.'
  ].join('\n'));
  const start = parsed.routines.find(routine =>
    routine.name.normalizedName === 'start'
  );
  const call = start?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'wait for');
  assert.equal(call?.addressType?.normalizedName, 'pointer');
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
      name: 'Types.plain',
      text: [
        'An color is an record.',
        'An very clear color is an color.'
      ].join('\n')
    },
    {
      name: 'Routines.plain',
      text: [
        'To pick an very clear color:',
        '  Exit.'
      ].join('\n')
    }
  ]);
  const typeDocument = documents.find(document =>
    document.uri.endsWith('/Types.plain')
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
    '  Add 1.',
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
    '  Add 1.',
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
    'An byte is an record.',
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
    'A number is a byte.',
    'A byte is a record.',
    'A person is a record with a number called age.',
    'The person is a person.',
    'To use a number called value:',
    '  Exit.',
    'To run something with a number called unused:',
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
  caller.calls = [];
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

test('resolves field aliases and right-truncated field names', () => {
  const source = [
    'A number is a record.',
    'A fraction is a record with',
    '  A numerator number and',
    '  A denominator number,',
    '  A top number at the numerator and',
    '  A bottom number at the denominator.',
    'A byte pointer is a record.',
    'A string is a record with',
    '  A byte pointer called first byte pointer and',
    '  A byte pointer called first and',
    '  A byte pointer called last byte pointer.',
    'The string is a string.',
    'To use a byte pointer called value:',
    '  Exit.',
    'To inspect:',
    "  Use the string's first.",
    "  Use the string's last."
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const target = parsed.routines.find(routine =>
    routine.name.normalizedName === 'use'
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'inspect'
  );

  assert.deepEqual(parsed.diagnostics, []);
  const fraction = parsed.declarations.find(declaration =>
    declaration.name.normalizedName === 'fraction'
  );
  assert.deepEqual(
    fraction?.fields?.map(field => field.type.name),
    ['number', 'number', 'number', 'number']
  );
  assert.ok(target);
  assert.ok(caller);
  const bytePointerType = parsed.declarations.find(declaration =>
    declaration.name.normalizedName === 'byte pointer'
  )?.name;
  assert.ok(bytePointerType);
  target.parameters = [{
    name: {
      name: 'value',
      normalizedName: 'value',
      range: target.name.range
    },
    type: bytePointerType,
    grammaticalNumber: 'singular'
  }];

  let state = {
    hasValidBooleanReturn: false,
    hasDecodeInstruction: false
  };
  const diagnostics = [];
  const workItems = getRoutineStatementWorkItems(source, caller);
  caller.calls = [];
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
  assert.deepEqual(
    caller.calls.map(call => call.fieldAccesses?.[0]?.target.name.name),
    ['first', 'last byte pointer']
  );
});

test('parses type-first possessive computed-field headers', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    'A number is a record.',
    "To put a byte's magnitude into a number:"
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
    'To add an pbyte called address into an number called total:',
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
      name: 'Types.plain',
      text: [
        'An number is an record.',
        'An unit is an number.',
        'An bit is an unit.',
        'An color code is an number.'
      ].join('\n')
    },
    {
      name: 'Routines.plain',
      text: [
        'To shift an number to the right some bits;',
        'To shift an number some bits to the right:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'test.plain',
      text: [
        'To convert an color code into an number:',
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
        'To shift an number some bits to the left;',
        'To shift an number to the left some bits:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test an number called value and some bits called offset count:',
        '  Shift the value to the left [using] the offset count.'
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
    'An box is an record.',
    'An index is an number.',
    'An twip is an number.',
    'To move an index over an number: Exit.',
    'To move an picture using some twips: Exit.',
    'To move an picture using an pair: Exit.',
    'To move an spot into an pair: Exit.',
    'To move an box using an pair: Exit.',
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
    'An shape is an record.',
    'An color is an record.',
    'To draw an string using an number and an color: Exit.',
    'To draw an shape using an number and an color: Exit.',
    'To draw an shape: Exit.',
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
    '  Move the text box\'s origin using the difference.',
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
        'Move the text box\'s origin using the difference'
  );

  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['the text box\'s origin', 'the difference']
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
    'An width is an number.',
    'An box is an record.',
    'An real box is an record with an number called width.',
    'To put an number into an width: Exit.',
    'To put an string into an width: Exit.',
    'To put an picture into an width: Exit.',
    'To put a box\'s width into an number: Exit.',
    'To test an box and an real box:',
    '  Put the box\'s width into an width.',
    '  Put the real box\'s width into an width.',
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
    access.target.computedField?.name.normalizedName === 'width'
  ));
  assert.ok(caller?.calls[1].fieldAccesses?.some(access =>
    access.target.name.normalizedName === 'width'
  ));
  assert.equal(caller?.calls[0].target?.parameters[0].type.normalizedName, 'number');
  assert.equal(
    profileFor(
      optimizedMetrics,
      'Put the box\'s width into an width'
    )?.candidatesExamined,
    1
  );
  assert.equal(
    profileFor(
      optimizedMetrics,
      'Put the real box\'s width into an width'
    )?.candidatesExamined,
    1
  );
  assert.ok(
    (profileFor(
      completeMetrics,
      'Put the box\'s width into an width'
    )?.candidatesExamined ?? 0) > 1
  );
  assert.ok(
    (profileFor(
      completeMetrics,
      'Put the real box\'s width into an width'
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
          diagnostic.message.includes(' passed to routine "put"')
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
    'An substring is an string.',
    'An pair is an record.',
    'An picture is an record.',
    'To move an picture using an pair: Exit.',
    'To move an substring using an pair: Exit.',
    'To move an substring using an number: Exit.',
    'To move an substring using some twips: Exit.',
    'To test with an substring called substring:',
    '  Move the substring using 1.',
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
        .replace(/\.$/u, '') === 'Move the substring using 1'
    );
  const optimizedProfile = findCallProfile(optimizedMetrics);
  const completeProfile = findCallProfile(completeMetrics);

  assert.deepEqual(optimized.routines, complete.routines);
  assert.deepEqual(optimized.diagnostics, complete.diagnostics);
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['substring', 'twips']
  );
  assert.equal(optimizedProfile?.candidatesExamined, 2);
  assert.ok(optimizedProfile?.candidatesRejectedByTypeCompatibility >= 2);
  assert.equal(completeProfile?.candidatesExamined, 4);
});

test('does not resolve the plain integer literal to the structure parameter', () => {
  const source = [
    'An pair is an record.',
    'To receive an pair: Exit.',
    'To test:',
    '  Receive 1.',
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
    'An box is an record.',
    'An twip is an number.',
    'To move some twips: Exit.',
    'To move an box down some twips: Exit.',
    'To test with an box called box:',
    '  Move the box down 24 twips.',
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
        .replace(/\.$/u, '') === 'Move the box down 24 twips'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['box', 'twips']
  );
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['the box', '24 twips']
  );
  assert.equal(callProfile?.candidatesExamined, 1);
});

test('resolves range conditions with numeric arguments from cross-file boolean overloads', () => {
  const { documents } = createWorkspace([
    {
      name: 'Types.plain',
      text: [
        'An number is an record.',
        'An string is an record.',
        'An query byte is an string.'
      ].join('\n')
    },
    {
      name: 'Functions.plain',
      text: [
        ...Array(200).fill(''),
        'To decide if an byte is between an other byte and an third byte:',
        '  Say yes.',
        'To decide if an byte is between an number and an other number:',
        '  Say yes.'
      ].join('\n')
    },
    {
      name: 'Routines.plain',
      text: [
        'To convert an byte into an query byte:',
        '  If the byte is between 48 and 57, exit.',
        '  If the byte is between 65 and 90, exit.',
        '  If the byte is between 97 and 122, exit.'
      ].join('\n')
    }
  ]);
  const routines = documents.find(document =>
    document.uri.endsWith('/Routines.plain')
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
    'An substring is an string.',
    'The substring is an substring.',
    'The query string is an string.',
    'To decide if an string is an second string (compare diacritics):',
    '  Say yes.',
    'To test:',
    '  If the substring is the query string (compare diacritics), exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const conditional = caller.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional.target?.qualifier, '(compare diacritics)');
  assert.deepEqual(
    conditional.conditionArguments.map(argument => argument.name),
    ['the substring', 'the query string']
  );
});

test('resolves nothing as something in parameterized boolean conditions', () => {
  const parsed = parseTypeDeclarations([
    'A text is a record.',
    'To decide if something is selected in a text:',
    '  Say yes.',
    'To handle a text:',
    '  If nothing is selected in the text, exit.',
    '  Exit.'
  ].join('\n'));
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'handle'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target, predicate);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the text']
  );
  assert.deepEqual(
    conditional?.predicateCall?.variableAccesses?.map(access =>
      access.reference.name
    ),
    ['text']
  );
});

test('resolves yes and no as flag literals in boolean conditions', () => {
  const source = [
    'A flag has 4 bytes.',
    'To decide if a flag is another flag:',
    '  Say yes.',
    'To invert a flag:',
    '  If the flag is yes, put no into the flag; exit.',
    '  Put yes into the flag.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'invert'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target, predicate);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the flag', 'yes']
  );
  assert.equal(caller?.assignments.length, 2);
});

test('allows Say to return a flag variable in boolean functions', () => {
  const source = [
    'A flag has 4 bytes.',
    'To reverse a flag:',
    '  Exit.',
    'To decide if a byte is negative:',
    '  Reverse a flag.',
    '  Say the flag.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const routine = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const localVariable = routine?.localVariables.find(variable =>
    variable.name.normalizedName === 'flag'
  );
  const analysis = getDocumentAnalysis(parsed, source.length);
  const sayFlagOffset = source.lastIndexOf('flag.');
  const reference = analysis.findReferenceAt(sayFlagOffset, 'variable');

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(reference?.name, 'flag');
  assert.equal(
    analysis.getDeclaration(reference)?.range.start,
    localVariable?.name.range.start
  );
  assert.equal(analysis.findTypeDefinitionAt(sayFlagOffset), 'flag');
  assert.ok([...analysis.nodes.values()].some(node =>
    node.kind === 'variable-access' &&
    node.range.start === sayFlagOffset
  ));
});

test('rejects Say with a non-flag variable in boolean functions', () => {
  const parsed = parseTypeDeclarations([
    'To decide if a byte is negative using a byte called result:',
    '  Say the result.'
  ].join('\n'));

  assert.equal(
    parsed.diagnostics.some(diagnostic =>
      diagnostic.message === '"Say" requires the boolean literal "yes" or "no".'
    ),
    true
  );
});

test('resolves boolean conditions with the trailing routine-name suffix', () => {
  const parsed = parseTypeDeclarations([
    'An type is an record.',
    'An string is an record.',
    'To decide if an type can be reduced to an string using the primitive type name:',
    '  Say yes.',
    'To test an type:',
    '  If the type can\'t be reduced to "thing" using the primitive type name, exit.',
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
    'using the primitive type name'
  );
  assert.equal(conditional?.target, predicate);
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the type', '"thing"']
  );
});

test('resolves boolean conditions with plural partitive arguments', () => {
  const parsed = parseTypeDeclarations([
    'An elemento is an record.',
    'An elements is an record with some elemento.',
    'To decide if any of some elements are valid:',
    '  Say yes.',
    'To test some elements:',
    '  If any of the elements are valid, exit.',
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
    ['the elements']
  );
});

test('resolves generalized quantifier conditions using a possessive list argument', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A type is a record.',
    'A variable is a record.',
    'A monikette is a record with a string and a type and a variable.',
    'A routine is a record with some monikettes.',
    'To decide if any of some monikettes are negative words:',
    '  Say yes.',
    'To test a routine:',
    "  If any of the routine's monikettes are negative words, exit.",
    "  If all of the routine's monikettes are negative words, exit.",
    "  If none of the routine's monikettes are negative words, exit."
  ].join('\n'));
  const predicate = parsed.routines.find(routine =>
    routine.isBooleanFunction
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const conditions = caller?.conditionals ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  for (const condition of conditions) {
    assert.equal(condition.target, predicate);
    assert.deepEqual(
      condition.conditionArguments.map(argument => argument.name),
      ["the routine's monikettes"]
    );
  }
});

test('does not split conditional conditions at commas inside string literals', () => {
  const parsed = parseTypeDeclarations([
    'An string is an record.',
    'To decide if an string is an string called other:',
    '  Say yes.',
    'To decide if an string is empty:',
    '  If the string is ",", say yes.',
    '  Say no.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'is empty'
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
    'An flag is an record.',
    'To decide if an flag is raised:',
    '  Say yes.',
    'To raise an flag:',
    '  Exit.',
    'To test:',
    '  If an flag is raised, raise the flag.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const condition = caller?.conditionals[0];
  const localVariable = caller?.localVariables.find(variable =>
    variable.name.normalizedName === 'flag'
  );
  const conditionOffset = source.indexOf('flag is');
  const analysis = getDocumentAnalysis(parsed, source.length);
  const conditionReference = analysis.findReferenceAt(conditionOffset);

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(condition?.predicateCall?.localVariables?.[0], localVariable);
  assert.equal(localVariable?.type.normalizedName, 'flag');
  assert.equal(
    caller?.calls.find(call => call.name.name === 'raise')?.target?.name.normalizedName,
    'raise'
  );
  assert.equal(conditionReference?.kind, 'variable');
  assert.equal(conditionReference?.declaration, true);
  assert.equal(analysis.getDeclaration(conditionReference)?.name, 'flag');
});

test('resolves boolean condition contractions as parameter separators', () => {
  const source = [
    'An position is an record.',
    'An text caret is an position.',
    'An text box is an record with an text caret.',
    'To decide if the text caret of an text box is over the last line:',
    '  Say yes.',
    'To test using an text box:',
    '  If the text caret of the text box is over the last line, exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.conditionals.length > 0
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.name.name, 'is over the last line');
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the text box']
  );
  assert.deepEqual(conditional?.predicateCall?.fieldAccesses ?? [], []);
  assert.deepEqual(
    conditional?.predicateCall?.variableAccesses?.map(access =>
      access.reference.name
    ),
    ['text box']
  );
});

test('preserves not in definite-article variable names while masking predicate negation', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A tag is a number.',
    'The not tag is a tag equal to 16.',
    'A fragment is a record with a tag.',
    'To decide if a number is another number:',
    '  Say yes.',
    'To decide if a tag is defenestrated:',
    '  Say yes.',
    'To test a fragment and a tag:',
    "  If the fragment's tag is the not tag, exit.",
    '  If the tag is not 0, exit.',
    '  If the tag is not defenestrated, exit.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const [
    comparison,
    negatedComparison,
    negatedPredicate
  ] = caller?.conditionals ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(comparison?.target?.name.normalizedName, 'is');
  assert.deepEqual(
    comparison?.conditionArguments.map(argument => argument.name),
    ["the fragment's tag", 'the not tag']
  );
  assert.equal(negatedComparison?.target?.name.normalizedName, 'is');
  assert.deepEqual(
    negatedComparison?.conditionArguments.map(argument => argument.name),
    ['the tag', '0']
  );
  assert.equal(
    negatedPredicate?.target?.name.normalizedName,
    'is defenestrated'
  );
});

test('resolves boolean conditions with a definite-article of-prefix', () => {
  const source = [
    'A text is a record.',
    'To decide if the caret of a text is on the last line:',
    '  Say yes.',
    'To handle a text:',
    '  If the caret of the text is on the last line, exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'handle'
  );
  const conditional = caller?.conditionals[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(conditional?.target?.name.name, 'is on the last line');
  assert.deepEqual(
    conditional?.conditionArguments.map(argument => argument.name),
    ['the text']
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
    'An substring is an string.',
    'A string is an string.',
    'To decide if an pointer is maior do que an other pointer:',
    '  Say yes.',
    'To decide if an string is an second string (compare diacritics):',
    '  Say yes.',
    'To move an string using an number:',
    '  Exit.',
    'To test (wrapped text box):',
    '  Put the string\'s first byte plus 1 into a substring\'s first byte.',
    '  If the substring\'s last byte is bigger than the string\'s last byte, exit.',
    '  If the substring is the string (compare diacritics), exit.',
    '  Move the substring using 1.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'substring' &&
    variable.type.normalizedName === 'substring'
  ));
  assert.deepEqual(
    caller.conditionals.map(conditional =>
      conditional.target?.parameters.map(parameter => parameter.type.normalizedName)
    ),
    [['pointer', 'pointer'], ['string', 'string']]
  );
  assert.equal(caller.calls.at(-1).target?.name.normalizedName, 'move');
});

test('declares a local structure variable used as a possessive assignment destination', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A spot is a record with a number called y.',
    'A figure is a record.',
    'To multiply a spot by a number:',
    '  Exit.',
    'To append a spot to a figure:',
    '  Exit.',
    'To test a figure:',
    '  Put 1 into a spot\'s y.',
    '  Multiply the spot by 1.',
    '  Append the spot to the figure.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.ok(caller?.localVariables.some(variable =>
    variable.name.normalizedName === 'spot' &&
    variable.type.normalizedName === 'spot'
  ));
  assert.deepEqual(
    caller?.calls.map(call => call.target?.name.normalizedName),
    ['multiply', 'append']
  );
});

test('resolves local, parameter, and global variable abbreviations', () => {
  const source = [
    'A number is a record.',
    'A total number is a number.',
    'The global value number is a number.',
    'To put a number called value into a number called destination:',
    '  Exit.',
    'To add a number called addend to a number called total:',
    '  Exit.',
    'To double a number called amount:',
    '  Exit.',
    'To test a total number:',
    '  Put 1 into a value number.',
    '  Add the value to the total.',
    '  Double the value.',
    '  Double the global value.',
    '  Exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(caller);
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'value number'
  ));
  assert.deepEqual(
    caller.calls.map(call => call.target?.name.normalizedName),
    ['put', 'add', 'double', 'double']
  );
  assert.deepEqual(
    caller.calls.map(call =>
      call.variableAccesses?.map(access => access.reference.name) ?? []
    ),
    [[], ['value', 'total'], ['value'], ['global value']]
  );
});

test('resolves all arithmetic operators for pointer and numeric operands', () => {
  const header = [
    'An pointer is an record.',
    'An pbyte is an pointer to an byte.',
    'An pnumber is an pointer to an number.',
    'An byte adress is an pbyte.',
    'An number adress is an pnumber.',
    'An number is an record.',
    'An twip is an number.',
    'An char amount is some twips.',
    'An fraction is an number.',
    'An octet is an byte.',
    'To use an pointer: Exit.',
    'To use an byte: Exit.',
    'To use an number: Exit.',
    'To use an fraction: Exit.',
    'To test an byte adress called byte pointer and an number adress called number pointer and an octet called byte and an char amount called number:'
  ];
  const pairs = [
    ['the byte pointer', 'the number pointer', 'pointer'],
    ['the byte pointer', 'the number', 'pointer'],
    ['the number', 'the byte pointer', 'pointer'],
    ['the byte pointer', 'the byte', 'pointer'],
    ['the byte', 'the byte pointer', 'pointer'],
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
    'An coordinate is some twips.',
    'An pair is an record with',
    '  An number called X number and',
    '  An number called Y number.',
    'An spot is an pair with',
    '  An coordinate called coordinate X and',
    '  An coordinate called coordinate Y.',
    'To multiply an pair by an number:',
    '  Exit.',
    'To add an number into an other number:',
    '  Exit.',
    'To test an spot called center and an second spot:',
    '  Multiply the second spot by 24 px.',
    '  Add the center\'s coordinate X minus 299 pixels into the second spot\'s coordinate X.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    caller?.calls.map(call => call.target?.name.normalizedName),
    ['multiply', 'add']
  );
});

test('resolves mixed-number scalar arguments written with a hyphen', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A twip is a number.',
    'An inch is 1440 twips.',
    'A box is a record.',
    'A sheet is a box.',
    'A landscape sheet is a sheet.',
    'To make a box some twips by some other twips:',
    '  Exit.',
    'To begin a landscape sheet:',
    '  Make the landscape sheet 11 inches by 8-1/2 inches.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'begin'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'make');
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['the landscape sheet', '11 inches', '8-1/2 inches']
  );
  assert.deepEqual(
    call?.target?.parameters.map(parameter => parameter.type.normalizedName),
    ['box', 'twips', 'twips']
  );
});

test('does not treat the conjunction and as an article before a scalar literal', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A saturation is 1000 numbers.',
    'A color has a saturation.',
    'To limit a number to another number and a third number:',
    '  Exit.',
    'To convert a color:',
    "  Limit the color's saturation to 1 and 239."
  ].join('\n'));
  const convert = parsed.routines.find(routine =>
    routine.name.normalizedName === 'convert'
  );
  const limit = convert?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(limit?.target?.name.normalizedName, 'limit');
  assert.deepEqual(
    limit?.arguments.map(argument => argument.name),
    ["the color's saturation", '1', '239']
  );
});

test('preserves the scalar quantity type when divided by the unitless number', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An twip amount is some twips.',
    'The twips are some twips.',
    'To move some twips:',
    '  Exit.',
    'To test:',
    '  Move the twips divided by 8.'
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
    'An width is some twips.',
    'An char amount is some twips.',
    'An fraction is an record with an number called numerator and an number called denominator.',
    'An box is an record.',
    'To pick an number between an other number and an third number:',
    '  Exit.',
    'To put a box\'s width into an width:',
    '  Exit.',
    'To move an box near the left of an second box:',
    '  Pick an char amount between 0 and the box\'s width times 3/4.',
    '  Pick an char amount between 0 and 3/4 times the box\'s width.'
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
      'the box\'s width times 3/4'
    ],
    [
      'char amount',
      '0',
      '3/4 times the box\'s width'
    ]
  ]);
  assert.ok(calls.every(call =>
    call.computedFieldAccesses?.some(access =>
      access.target.computedField?.name.normalizedName === 'width'
    )
  ));
});

test('resolves divided scalar arguments after contracted definite articles', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An twip amount is some twips.',
    'An box is an record with an number called coordinate X.',
    'To outdent an box by some twips:',
    '  Exit.',
    'To test an box and some twips:',
    '  Outdent the box by the twips divided by 2.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'outdent');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    'the box',
    'twips divided by 2'
  ]);
});

test('splits routine arguments at the typed parameter with no separator word', () => {
  const source = [
    'An number is an record.',
    'An line is an record.',
    'An line horizontal is an line.',
    'An box is an record with an number.',
    'An fraction is an record.',
    'To make an line across an box an fraction on the way up from the base;',
    'To imagine an line across an box an fraction on the way up from the base:',
    '  Exit.',
    'To test using an line horizontal and an box and an fraction:',
    '  Imagine the line horizontal across the box the fraction on the way up from the base.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine => routine.calls.length > 0);
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.name.normalizedName, 'imagine');
  assert.deepEqual(call?.arguments.map(argument => argument.name), [
    'the line horizontal',
    'box',
    'the fraction'
  ]);
});

test('does not treat a definite article after of as a routine parameter', () => {
  const parsed = parseTypeDeclarations([
    'A horizontal line is a record.',
    'A fraction is a record.',
    'A box is a record.',
    'To imagine a horizontal line a fraction of the way up from the bottom of a box:',
    '  Exit.',
    'To make a horizontal line a fraction of the way up from the bottom of a box:',
    '  Exit.'
  ].join('\n'));
  const imagine = parsed.routines.find(routine =>
    routine.name.normalizedName === 'imagine'
  );
  const make = parsed.routines.find(routine =>
    routine.name.normalizedName === 'make'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    imagine?.parameters.map(parameter => parameter.type.normalizedName),
    ['horizontal line', 'fraction', 'box']
  );
  assert.deepEqual(
    make?.parameters.map(parameter => parameter.type.normalizedName),
    ['horizontal line', 'fraction', 'box']
  );
});

test('resolves scalar units passed to numeric structure parameters across files', () => {
  const typeSource = [
    'An number is an record.',
    'An twip is an number.',
    'An pixel are 15 twips.'
  ].join('\n');
  const routineSource = [
    'An box is an record.',
    'To outdent an box some numbers called twips:',
    '  Exit.'
  ].join('\n');
  const callerSource = [
    'To test with an box called box:',
    '  Outdent the box 1 pixel.',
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
  assert.equal(call.target?.name.normalizedName, 'outdent');
  assert.deepEqual(call.arguments.map(argument => argument.name), [
    'the box',
    '1 pixel'
  ]);
});

test('resolves preserved original parameter names with the original parameter type', () => {
  const source = [
    'An number is an record.',
    'An osmosian degree is an number.',
    'An orientation is some osmosian degrees.',
    'An vertical offset is an number.',
    'An horizontal offset is an number.',
    'To normalize an orientation:',
    '  Exit.',
    'To get an vertical offset and an horizontal offset using an orientation called orientation:',
    '  Privatize the orientation.',
    '  Normalize the orientation.',
    '  Normalize the original orientation.'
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
    'original orientation'
  );
  assert.ok(getParsedReferences(parsed).some(reference =>
    reference.kind === 'variable' &&
    reference.name === 'orientation' &&
    source.slice(reference.range.start, reference.range.end) === 'orientation' &&
    reference.scope === caller.range.start
  ));
  assert.ok(getParsedReferences(parsed).some(reference =>
    reference.kind === 'variable' &&
    reference.name === 'orientation' &&
    source.slice(reference.range.start, reference.range.end) === 'original orientation'
  ));
  const analysis = getDocumentAnalysis(parsed, source.length);
  const originalOffset = source.indexOf('original orientation');
  const originalReference = analysis.findReferenceAt(originalOffset);
  const declaration = analysis.getDeclaration(originalReference);
  assert.equal(declaration?.name, 'orientation');
  assert.ok(declaration?.range.start >= caller.range.start);
});

test('preserves the shared scalar scale through multiplication and division', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An coordinate is some twips.',
    'An horizontal offset is an number.',
    'A coordinate is an coordinate.',
    'The horizontal offset is an horizontal offset.',
    'The twips are some twips.',
    'To add an number into an other number:',
    '  Exit.',
    'To test:',
    '  Add the horizontal offset times the twips divided by 10000 into the coordinate.'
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
      'the horizontal offset times the twips divided by 10000',
      'the coordinate'
    ]
  );
});

test('preserves a scalar type when multiplied by a unitless number', () => {
  const source = [
    'A byte is a record.',
    'A number is a record with a first byte, a second byte, a third byte and a fourth byte.',
    'A twip is a number.',
    'A coord is some twips.',
    'A rise is a number.',
    'A run is a number.',
    'A pair is a record with an x number and a y number.',
    'A spot is a pair with an x coord and a y coord.',
    'A line is a record with an end spot.',
    'To add a number to another number: Exit.',
    'To test given a run and a rise and some numbers called twips and a line:',
    '  Add the run times the twips divided by 10000 to the line\'s end\'s x.',
    '  Add the rise times the twips divided by 10000 to the line\'s end\'s y.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test given'
  );
  const calls = caller?.calls ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'add'
  ));
  assert.deepEqual(
    calls.map(call => call.arguments.map(argument => argument.name)),
    [[
      'the run times the twips divided by 10000',
      'the line\'s end\'s x'
    ], [
      'the rise times the twips divided by 10000',
      'the line\'s end\'s y'
    ]]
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
    '  Round the byte amount up using the closest power of two.'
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
    'An thing is an pointer to an thing record.',
    'An thing record is an record.',
    'An text box is an thing.',
    'An number is an record.',
    'An grid is an record.',
    'To decide if an pointer is an number;',
    'To decide if an pointer is an other pointer;',
    'To decide if an number is an other number:',
    '  Say yes.',
    'To put a text box\'s grid into an grid:',
    '  If the text box is nil, exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const computedFieldRoutine = parsed.routines.find(routine =>
    routine.computedField?.name.name === 'grid'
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
    '  An number called X number and',
    '  An number called Y number.',
    'An spot is an pair.',
    'An origin is an spot.',
    'An text box is an record.',
    'An grid is an pair.',
    'To put a text box\'s origin into an spot: Exit.',
    'To put a text box\'s grid into an grid: Exit.',
    'To put an pair into an other pair: Exit.',
    'To atualize an text box:',
    '  Put the text box\'s origin divided by the text box\'s grid into a pair.',
    '  Put the text box\'s origin divided by the text box\'s grid into a pair.'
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
        'the text box\'s origin divided by the text box\'s grid',
        'pair'
      ],
      [
        'the text box\'s origin divided by the text box\'s grid',
        'pair'
      ]
    ]
  );
  for (const call of calls) {
    assert.equal(call.target?.name.normalizedName, 'put');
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
    '  Add the value plus 2.',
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
  assert.equal(slowestCall.normalizedName, 'add');
  assert.equal(slowestCall.slowestCandidates.length, 2);
  assert.ok(slowestCall.slowestCandidates.every(candidate =>
    candidate.routineName === 'add' &&
    candidate.argumentCount === 1 &&
    candidate.durationMs >= candidate.argumentSplittingMs
  ));
});

test('tries the longest routine name first without changing overload resolution', () => {
  const source = [
    'An number is an byte.',
    'To draw an byte:',
    '  Exit.',
    'To draw and fill an byte with an number:',
    '  Exit.',
    'To test:',
    '  Draw and fill 1 with 2.',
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
  assert.equal(call.target.name.name, 'draw and fill');
  assert.equal(optimizedCallProfile.candidatesExamined, 1);
  assert.equal(completeCallProfile.candidatesExamined, 2);
});

test('falls back to shorter routine names when the most specific match fails', () => {
  const source = [
    'An number is an byte.',
    'To draw an number:',
    '  Exit.',
    'To draw and fill an byte with an number:',
    '  Exit.',
    'To test:',
    '  Draw and fill 1.',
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
    'To draw the uppercase Y:',
    '  Exit.',
    'To test:',
    '  Draw the uppercase Y.',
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
  assert.equal(optimized.routines[3].calls[0].target.name.name, 'draw the uppercase Y');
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
    'The letter y is an byte.',
    'To do something:',
    '  Draw the letter y.',
    'To draw an byte: exit.',
    'To draw the letter y: exit.'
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
    'An numeric unit is an number.',
    'An square are 1440 numeric units.',
    'To draw an byte: Exit.',
    'To draw some squares: Exit.',
    'To draw some squares slantwise: Exit.',
    'To draw some squares slantways: Exit.',
    'To test:',
    '  Draw 1 square slantways.',
    '  Draw 2 squares slantways.',
    '  Draw 1/2 square slantways.',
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
    call.target.trailingNameSuffix === 'slantways'
  ));
  assert.deepEqual(
    calls.map(call => call.arguments[0].name),
    ['1 square', '2 squares', '1/2 square']
  );
  for (const statement of [
    'Draw 1 square slantways',
    'Draw 2 squares slantways',
    'Draw 1/2 square slantways'
  ]) {
    assert.equal(profileFor(optimizedMetrics, statement).candidatesExamined, 1);
    assert.ok(profileFor(completeMetrics, statement).candidatesExamined > 1);
  }
});

test('filters scalar literal overloads by type before candidate evaluation', () => {
  const source = [
    'An number is an record.',
    'An numeric unit is an number.',
    'An square are 1440 numeric units.',
    'An box is an record.',
    'To draw an byte: Exit.',
    'To draw an box: Exit.',
    'To draw an number: Exit.',
    'To draw an square: Exit.',
    'To draw some squares: Exit.',
    'To draw some squares slantways: Exit.',
    'To test:',
    '  Draw 1 square.',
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
  assert.equal(call.target.parameters[0].type.normalizedName, 'squares');
  assert.equal(optimizedCall.candidatesExamined, 1);
  assert.ok(optimizedCall.candidatesRejectedByTypeCompatibility >= 4);
  assert.equal(completeCall.candidatesExamined, 6);
});

test('falls back when the matching trailing routine-name suffix has incompatible arguments', () => {
  const source = [
    'An number is an byte.',
    'An numeric unit is an number.',
    'An square are 1440 numeric units.',
    'An string is an record.',
    'To draw some squares: Exit.',
    'To draw an string slantways: Exit.',
    'To test:',
    '  Draw 1 square slantways.',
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
  assert.equal(call.target.parameters[0].type.normalizedName, 'squares');
  assert.equal(profile.candidatesExamined, 1);
});

test('uses literal types to skip incompatible single-parameter overloads', () => {
  const source = [
    'An string is an record.',
    'An hex string is an record.',
    'To draw an byte: Exit.',
    'To draw an string: Exit.',
    'To draw an hex string: Exit.',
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
    ['string', 'hex string', 'byte']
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
    'An lightness is an number.',
    'An brightness is an lightness.',
    'An percentual is an number.',
    'An color is an record with an lightness.',
    'To pick an number between an other number and an third number:',
    '  Exit.',
    'To pick an lightness between an percentual and an other percentual:',
    '  Exit.',
    'To pick an color between an second color and an third color:',
    '  Pick the color\'s lightness between the second color\'s lightness and the third color\'s lightness.'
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
    'An amount is an number.',
    'To double an count:',
    '  Exit.',
    'To test:',
    '  Double 123.',
    '  Double the amount.'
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
    'An hex string is an record.',
    'To combine an string with an byte: Exit.',
    'To combine an byte with an hex string: Exit.',
    'To combine an string with an hex string: Exit.',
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
    ['string', 'hex string']
  );
  assert.ok(
    optimizedCall.expressionTypeResolutions <
    completeCall.expressionTypeResolutions
  );
});

test('does not treat hexadecimal digits as routine argument separators', () => {
  const parsed = parseTypeDeclarations([
    'An hex string is an record.',
    'An address is an record.',
    'An fragmento is an record.',
    'The address is an address.',
    'To append an hex string and an address into an fragmento:',
    '  Exit.',
    'To test with an fragmento:',
    '  Append $E8 and the address into the fragmento.',
    '  Append $e8 and the address into the fragmento.',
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
      ['$E8', 'the address', 'the fragmento'],
      ['$e8', 'the address', 'the fragmento']
    ]
  );
});

test('does not treat hexadecimal digits as articles before scalar literals', () => {
  const parsed = parseTypeDeclarations([
    'An number is an record.',
    'An hex string is an record.',
    'To attach an hex string and an number and another hex string to a third hex string:',
    '  Exit.',
    'To test with an number and an hex string:',
    '  Attach $B9 and the number and $6A004975FB to the hex string.',
    '  Exit.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test with'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'attach');
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    ['$B9', 'the number', '$6A004975FB', 'the hex string']
  );
});

test('tries the derived-type overload first and stops after an exact match', () => {
  const source = [
    'An character is an byte.',
    'The x is an character.',
    'To run:',
    '  do something with the x.',
    'To do something with an byte: exit.',
    'To do something with an character: exit.'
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
    'To do something with an byte and an record: exit.',
    'To do something with an record and an byte: exit.'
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
    'An nibble is an byte.',
    'An nibble string is an byte.',
    'An location is an record.',
    'An spot is an record with An location called location X.',
    'An rectangle is an record with An location called X1 location, An location called location X2.',
    'An string is an record.',
    'The user is an string.',
    'To receive an byte:',
    '  Exit.',
    'To receive an nibble:',
    '  Exit.',
    'To receive an nibble string:',
    '  Exit.',
    'To receive an location:',
    '  Exit.',
    'To receive an string:',
    '  Exit.',
    'To put a rectangle\'s center into an spot:',
    '  Put the rectangle\'s X1 location plus the rectangle\'s location X2 into the spot\'s location X.',
    'To consuma an spot:',
    '  Exit.',
    'To test with an rectangle and an string:',
    '  Receive the string as an nibble.',
    '  Receive the string like an nibble string.',
    '  Receive the string.',
    '  Receive the user.',
    '  Receive the rectangle\'s X1 location.',
    '  Consuma the rectangle\'s center.',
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
    reference.name === 'nibble'
  )));
  assert.ok(caller.calls.some(call => call.variableAccesses?.some(access =>
    access.reference.name === 'user'
  )));
  assert.ok(caller.localVariables?.some(variable =>
    variable.name.name === 'nibble'
  ));
  assert.equal(cached.diagnostics.length, 0, JSON.stringify(cached.diagnostics));
  assert.ok(cachedMetrics.routineResolutionProfile.argumentTypeCache.hits > 0);
});

test('resolves routine arguments cast with as or like', () => {
  const source = [
    'An path is an record.',
    'An designator is an record.',
    'An item is an record with',
    '  An designator called extension and',
    '  An designator called designator.',
    'To extract a designator from a path:',
    '  Exit.',
    'To adjust an item called item:',
    '  Extract the item\'s extension from the item\'s designator as a path.',
    '  Extract the item\'s extension from the item\'s designator like a path.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'adjust'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller?.calls.length, 2);
  assert.ok(caller?.calls.every(call =>
    call.target?.name.normalizedName === 'extract'
  ));
});

test('resolves inherited destination fields in arithmetic routine calls', () => {
  const source = [
    'An number is an record.',
    'An height is some twips.',
    'An twip is an number.',
    'An box is an record with',
    '  An number called Y1 coordinate and',
    '  An number called Y2 coordinate.',
    'An TEXTMETRIC is an record with',
    '  An number called tmHeight.',
    'An pair is an record with',
    '  An number called X number and',
    '  An number called Y number.',
    'An coordinate offset is an pair.',
    'To put a box\'s height into an height:',
    '  Exit.',
    'To add an number into an other number:',
    '  Exit.',
    'To test an coordinate offset called offset and an box called box and an TEXTMETRIC called text metric:',
    '  Add the box\'s height into the offset\'s Y number.',
    '  Add the text metric\'s tmHeight into the offset\'s Y number.',
    '  Add the box\'s height minus the text metric\'s tmHeight divided by 2 into an number.',
    '  Add the box\'s height minus the text metric\'s tmHeight divided by 2 into the offset\'s Y number.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller.calls[0].target?.name.normalizedName, 'add');
  assert.ok(caller.calls[0].fieldAccesses.some(access =>
    access.reference.name === 'Y number'
  ));
});

test('preserves implicit definite article contexts across overload candidates', () => {
  const source = [
    'An number is an record.',
    'An pair is an record with',
    '  An number called X number and',
    '  An number called Y number.',
    'To multiply an pair by an other pair:',
    '  Multiply the pair\'s X number by the other pair\'sX number.',
    '  Multiply the pair\'s Y number by the other pair\'s Y number.',
    'To multiply an number by an other number:',
    '  Intel $8B8508000000.',
    '  Intel $8B00.',
    '  Intel $8B9D0C000000.',
    '  Intel $F72B.',
    '  Intel $8B9D08000000.',
    '  Intel $8903.'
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
    'To receive an byte:',
    '  Exit.',
    'To receive an number:',
    '  Exit.',
    'To test:',
    '  Receive the missing value.',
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
    'An location is an record with an byte called value.',
    'An spot is an record with an byte called value.',
    'An box is an record with An location called location B and An spot called location C.',
    'A global box is an box.',
    'To receive an byte:',
    '  Exit.',
    'To receive an number:',
    '  Exit.',
    'To test:',
    '  Receive the global box\'s value.',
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
    '  An string called name and',
    '  An father.',
    'An father is an record with',
    '  An string called name.',
    'The client is an person.',
    'To do something:',
    '  Put "joão" into the client\'s name.',
    'To put an string into an second string: exit.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);

  const ambiguousDiagnostic = parsed.diagnostics.find(diagnostic =>
    diagnostic.message === 'Ambiguous structure field access "name".'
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
        'An father is an record with',
        '  An string called value.',
        'An person is an record with',
        '  An byte called value and',
        '  An father.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The client is an person.'
    },
    {
      name: 'routines.plain',
      text: [
        'To receive an byte:',
        '  Exit.',
        'To receive an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test:',
        '  Receive the client\'s value.'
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
    'called years'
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
    'An car is an record.',
    'The text is an person.',
    'The value is an byte.',
    'The current car is an car.',
    'To count using an byte called letter:',
    '  Privatize the letter.',
    '  Put 1 plus 2 into an amount.',
    '  Write "result" into the text.',
    '  Exit.',
    'To drive an car called veículo:',
    '  Exit.',
    'To do something:',
    '  Drive the current car.',
    '  Loop.',
    '    Push the value.',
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
    'An pixel is 15 twips.',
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

test('resolves target type as a field name in nested possessive access', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A string is a record.',
    'A pointer is a record.',
    'A thing record is a record.',
    'A thing is a pointer to a thing record.',
    'A type is a thing with a number called length and a type called target type.',
    'A routine is a record with a string called body string.',
    'To append a number then a string to another string:',
    '  Exit.',
    'To test given a type and a routine:',
    "  Append the type's target type's length then \".\" to the routine's body string."
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test given'
  );
  const call = caller?.calls.find(item =>
    item.arguments[0]?.name === "the type's target type's length"
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'append');
  const resolvedFields = call?.fieldAccesses.map(access =>
    access.target.name?.normalizedName
  ) ?? [];
  assert.ok(resolvedFields.includes('target type'));
  assert.ok(resolvedFields.includes('length'));
});

test('projects inferred global literal initializers for every supported literal kind', () => {
  const source = [
    'The integer is 1.',
    'A fraction is 1/2.',
    'The mixed number is 1+1/2.',
    'The hexadecimal is $ff.',
    'The text is "olá".',
    'The void is nil.'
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
    'The person name is an string equal to "João".'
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
    'An thing record is an record with an byte called value.',
    'An thing is an pointer to an thing record.',
    'An person is an thing.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const listNodes = [...analysis.nodes.values()].filter(node =>
    node.kind === 'list-declaration'
  );

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    listNodes.map(node => node.listDeclaration.name.name),
    ['thing', 'person']
  );
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'type-declaration'
    ).length,
    2
  );
});

test('pluralizes only the final word in a compound type name', () => {
  const parsed = parseTypeDeclarations([
    'A big house is a record.',
    'A small car is a record.'
  ].join('\n'));

  assert.equal(parsed.symbols.lookup('big houses')?.name, 'big house');
  assert.equal(parsed.symbols.lookup('small cars')?.name, 'small car');
  assert.equal(parsed.symbols.lookup('big houses')?.pluralName, 'big houses');
  assert.equal(parsed.symbols.lookup('small cars')?.pluralName, 'small cars');
});

test('projects special list fields as typed field accesses and type references', () => {
  const source = [
    'An string is an record.',
    'An pointer is an record.',
    'An thing record is an record with an byte called value.',
    'An thing is an pointer to an thing record.',
    'An person is an thing with an string called name.',
    'The people is some persons.',
    'To do something:',
    '  If the people\'s first person\'s name is nil, exit.',
    '  If the people\'s next person\'s name is nil, exit.',
    '  If the people\'s previous person\'s name is nil, exit.',
    '  If the people\'s last person\'s name is nil, exit.',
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
    ['first', 'next', 'previous', 'last']
  );
  assert.deepEqual(
    listFieldNodes.map(node =>
      source.slice(
        node.listFieldAccess.elementType.range.start,
        node.listFieldAccess.elementType.range.end
      )
    ),
    ['person', 'person', 'person', 'person']
  );
  for (const node of listFieldNodes) {
    const typeReference = analysis.findReferenceAt(
      node.listFieldAccess.elementType.range.start,
      'type'
    );
    assert.equal(typeReference.name, 'person');
    assert.equal(
      analysis.findTypeDefinitionAt(node.listFieldAccess.elementType.range.start),
      'person'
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

test('resolves a bare list last field before accessing an item field', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A count is a number.',
    'A string is a record.',
    'A pointer is a record.',
    'A thing record is a record.',
    'A thing is a pointer to a thing record.',
    'A row# is a number.',
    'A row is a thing with a row# and a string.',
    'A text is a thing with some rows.',
    'To put a number into another number:',
    '  Exit.',
    'To check a text:',
    '  Put the text\'s rows\' last\'s row# into a count.'
  ].join('\n'));
  const getter = parsed.routines.find(routine =>
    routine.name.normalizedName === 'check'
  );
  const call = getter?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'put');
  assert.deepEqual(
    getter?.listSpecialFieldAccesses.map(access => access.kind),
    ['last']
  );
  const fieldNames = call?.fieldAccesses.map(
    access => access.target.name?.normalizedName
  );
  assert.ok(fieldNames?.includes('rows'));
  assert.ok(fieldNames?.includes('row#'));
});

test('prefers an abbreviated direct field over repeated nested field matches', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    'A number is a record with a first byte, a second byte, a third byte and a fourth byte.',
    'A string is a record.',
    'A date/time is a record with',
    '  A year number,',
    '  A month number,',
    '  A week day number,',
    '  A day number,',
    '  An hour number,',
    '  A minute number,',
    '  A second number,',
    '  A millisecond number.',
    'To zero fill a number given a number called count and append it to a string:',
    '  Exit.',
    'To put a date/time\'s string into a string:',
    '  Zero fill the date/time\'s second given 2 and append it to the string.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'put a date/time\'s string'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'zero fill');
  assert.equal(
    call?.fieldAccesses[0].target.name?.normalizedName,
    'second number'
  );
  assert.equal(
    call?.fieldAccesses[0].target.type?.normalizedName,
    'number'
  );
});

test('resolves a nested pair field using the routine parameter type', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    'A number is a record with a first byte, a second byte, a third byte and a fourth byte.',
    'A twip is a number.',
    'A length is some twips.',
    'A column# is a number.',
    'A row# is a number.',
    'A pair is a record with an x number and a y number.',
    'A position is a pair with a column# and a row#.',
    'A caret is a position.',
    'A string is a record.',
    'A row is a record with a string.',
    'A selection is a record with a caret column#, a caret row# and a caret at the caret column#.',
    'A text is a record with a selection.',
    'To put a number and another number into a pair: Exit.',
    'To put a string\'s length into a length: Exit.',
    'To check a row and a text:',
    '  Put the row\'s string\'s length and the text\'s caret row# minus 1 into the text\'s caret.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'check'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'put');
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    [
      'the row\'s string\'s length',
      'the text\'s caret row# minus 1',
      'the text\'s caret'
    ]
  );
});

test('uses the routine parameter type to choose a full abbreviated field', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    'A number is a record with a first byte, a second byte, a third byte and a fourth byte.',
    'A column# is a number.',
    'A row# is a number.',
    'A pair is a record with an x number and a y number.',
    'A position is a pair with a column# and a row#.',
    'An anchor is a position.',
    'A caret is a position.',
    'A selection is a record with',
    '  An anchor column#,',
    '  An anchor row#,',
    '  An anchor at the anchor column#,',
    '  A caret column#,',
    '  A caret row#,',
    '  A caret at the caret column#.',
    'A text is a record with a selection.',
    'A spot is a pair.',
    'To put a selection into another selection: Exit.',
    'To get a spot given a position and a text: Exit.',
    'To check a text:',
    '  Put the text\'s selection into a selection.',
    '  Get a spot given the selection\'s anchor and the text.',
    '  Get a spot given the selection\'s caret and the text.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'check'
  );
  const calls = caller?.calls.filter(call =>
    call.target?.name.normalizedName === 'get'
  ) ?? [];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(call => call.arguments.map(argument => argument.name)),
    [
      ['spot', 'the selection\'s anchor', 'the text'],
      ['spot', 'the selection\'s caret', 'the text']
    ]
  );
  assert.ok(calls[0].fieldAccesses?.some(access =>
    access.target.name?.normalizedName === 'anchor at the anchor column#'
  ));
  assert.ok(calls[1].fieldAccesses?.some(access =>
    access.target.name?.normalizedName === 'caret at the caret column#'
  ));
});

test('does not split routine arguments on a word inside a hyphenated type name', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A name is a string.',
    'A plural name is a name.',
    'A number is a record.',
    'A type is a record.',
    'The types are some types.',
    'A built-in type is a type.',
    'A length is a number.',
    'To add a type to some types given a name and a name called plural name and a name called base name:',
    '  Exit.',
    'To add a built-in type given a name and a plural name and a length:',
    '  Add the built-in type to the types given the name and the plural name and the name.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.parameters[0]?.type.normalizedName === 'built-in type'
  );
  const call = caller?.calls[0];

  assert.equal(call?.target?.name.normalizedName, 'add');
  assert.ok(!parsed.diagnostics.some(diagnostic =>
    diagnostic.message.includes(
      'No compatible routine found for "Add the built-in type to the types given'
    )
  ));
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    [
      'the built-in type',
      'the types',
      'the name',
      'the plural name',
      'the name'
    ]
  );
});

test('resolves a list last selector before nested abbreviated fields', () => {
  const parsed = parseTypeDeclarations([
    'A byte is a record.',
    'A pointer is a pointer to a byte.',
    'A thing record is a record.',
    'A thing is a pointer to a thing record.',
    'A byte pointer is a pointer to a byte.',
    'A string is a record with a byte pointer called first byte pointer and a byte pointer called last byte pointer.',
    'A color is a record.',
    'A quora is a thing with a string and a color.',
    'A terminal is a thing with some quoras.',
    'To remove the last byte from a string:',
    '  Exit.',
    'To test given a terminal:',
    "  Remove the last byte from the terminal's quoras' last's string.",
    "  Remove the last byte from the terminal's quoras' last quora's string."
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test given'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller?.calls.length, 2);
  for (const resolvedCall of caller?.calls ?? []) {
    assert.equal(
      resolvedCall.target?.name.normalizedName,
      'remove the last byte from'
    );
    assert.deepEqual(
      resolvedCall.fieldAccesses?.map(access =>
        access.target.name?.normalizedName
      ),
      ['quoras', 'string']
    );
  }
  assert.deepEqual(
    caller?.listSpecialFieldAccesses.map(access => access.kind),
    ['last', 'last']
  );
});

test('resolves abbreviated last access on a list derived from things', () => {
  const parsed = parseTypeDeclarations([
    'A string is a record.',
    'A pointer is a pointer to a record.',
    'A thing record is a record with a string.',
    'A thing is a pointer to a thing record.',
    'Some things has a first thing and a last thing.',
    'To consume a string:',
    '  Exit.',
    'To test given some things:',
    "  Consume the things' last's string."
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test given'
  );
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'consume');
  assert.deepEqual(
    caller?.listSpecialFieldAccesses.map(access => access.kind),
    ['last']
  );
  assert.ok(call?.fieldAccesses.some(access =>
    access.target.name?.normalizedName === 'string'
  ));
});

test.skip('projects explicit and implicit local declarations from assignments', () => {
  const source = [
    'An byte is an byte.',
    'An count is an byte.',
    'To make:',
    '  Put 1 into an count called amount.',
    '  Put 2 into an count.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const analysis = getDocumentAnalysis(parsed, source.length);
  const locals = parsed.routines[0].localVariables;

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(locals.length, 2);
  assert.equal(locals[0].name.name, 'amount');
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
    'To clean an string:',
    '  Exit.',
    'To test:',
    '  Clean an new string.',
    '  Check an second string.'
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
      ['new string', 'string', true],
      ['second string', 'string', true]
    ]
  );
  assert.equal(
    [...analysis.nodes.values()].filter(node =>
      node.kind === 'local-variable-declaration' &&
      ['new string', 'second string'].includes(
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
        'An wide string is an string.',
        'An number is an record.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To convert an string into an wide string and null terminate it:',
        '  Exit.',
        'To null terminate an wide string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To exercite using an string:',
        '  Convert the string into an wide string called wide host name and null terminate it.',
        '  Call "winhttp.dll" "WinHttpConnect" with',
        '    The wide host name\'s first byte [pswzServerName]',
        '  Returning an number.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];
  const wideString = caller.localVariables.find(variable =>
    variable.type.normalizedName === 'wide string'
  );
  const process = caller.processes[0];

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.ok(wideString);
  assert.equal(wideString.name.normalizedName, 'wide host name');
  assert.ok(process);
  assert.deepEqual(
    process.variableAccesses.map(access => access.reference.normalizedName),
    ['wide host name']
  );
});

test('ignores routine qualifiers when inferring locals but preserves call matching', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An column number is an number.',
        'An line is an record.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To calculate (to get an column number using an line):',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test using an column number:',
        '  Calculate (to get an column number using an line).',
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
  assert.equal(call.target.name.normalizedName, 'calculate');
  assert.equal(
    call.target.qualifier,
    '(to get an column number using an line)'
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
        'An garage is an record with',
        '  An string called color.',
        'An car is an record.',
        'The current car is an car.',
        'The client is an garage.',
        'To drive an car:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'consumer.plain',
      text: [
        'An sportive car is an car.',
        'To test:',
        '  Drive the current car.',
        '  Put "azul" into the client\'s color.'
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
  assert.equal(fieldReference.container, 'garage');
  assert.ok(index.getReferences(directory, fieldReference).some(candidate =>
    candidate.uri === declarations.uri && candidate.reference.declaration
  ));
  const fieldImpact = index.getAffectedDocumentsForDeclarationChanges(
    declarations.uri,
    directory,
    [{ kind: 'field', normalizedName: 'color', normalizedContainer: 'garage' }]
  );
  const variableImpact = index.getAffectedDocumentsForDeclarationChanges(
    declarations.uri,
    directory,
    [{ kind: 'variable', normalizedName: 'current car' }]
  );
  const routineImpact = index.getAffectedDocumentsForDeclarationChanges(
    declarations.uri,
    directory,
    [{ kind: 'routine', normalizedName: 'drive' }]
  );
  assert.ok(fieldImpact.has(consumer.uri));
  assert.ok(variableImpact.has(consumer.uri));
  assert.ok(routineImpact.has(consumer.uri));

  const graph = new DeclarationDependencyGraph(documents);
  const declarationRegions = graph.getRegions(declarations.uri);
  const consumerRegions = graph.getRegions(consumer.uri);
  const carTypeRegion = declarationRegions.find(region =>
    region.region.kind === 'type' &&
    region.region.name === 'car'
  );
  const consumerTypeRegion = consumerRegions.find(region =>
    region.region.kind === 'type' &&
    region.region.name === 'sportive car'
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
    [{ kind: 'field', normalizedName: 'color', normalizedContainer: 'garage' }]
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
        'An byte address is an pointer to an byte.',
        'An character is an byte.',
        'An char address is an byte address.',
        'An number is an record.',
        'An string is an record.',
        'An URL_COMPONENTS is an record with',
        '  An char address called lpszScheme and',
        '  An number called dwSchemeLength.',
        'An protocol name is an string.',
        'An simple URL is an record with an protocol name.'
      ].join('\n')
    },
    {
      name: 'conversion.plain',
      text: [
        'To convert an pointer and an number called char amount into an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test an simple URL:',
        '  Put a URL_COMPONENTS\'s magnitude into the URL_COMPONENTS\'s dwStructSize.',
        '  Convert the URL_COMPONENTS\'s lpszScheme and the URL_COMPONENTS\'s dwSchemeLength into the simple URL\'s protocol name.'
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
  assert.equal(call.target.name.normalizedName, 'convert');
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'the URL_COMPONENTS\'s lpszScheme',
      'the URL_COMPONENTS\'s dwSchemeLength',
      'the simple URL\'s protocol name'
    ]
  );
  assert.deepEqual(
    call.fieldAccesses.map(access => access.target.name.name),
    ['lpszScheme', 'dwSchemeLength', 'protocol name']
  );
});

test('resolves plural possessive fields in calls and conversions', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'A byte is a record.',
        'A pointer is a record with 4 bytes.',
        'A byte pointer is a pointer to a byte.',
        'A pchar is a byte pointer.',
        'A number is a record.',
        'A string is a record.',
        'A url is a string.',
        'A url record has',
        '  A scheme string,',
        '  A host name string,',
        '  A path string,',
        '  A extra string,',
        '  A port number.',
        'A urlcomponents is a record with',
        '  A number called dwstructsize,',
        '  A pchar called lpszscheme,',
        '  A number called dwschemelength,',
        '  A pchar called lpszhostname,',
        '  A number called dwhostnamelength,',
        '  A pchar called lpszurlpath,',
        '  A number called dwurlpathlength,',
        '  A pchar called lpszextrainfo,',
        '  A number called dwextrainfolength,',
        '  A number called nport.'
      ].join('\n')
    },
    {
      name: 'conversion.plain',
      text: [
        'To convert a pointer and a number called length to a string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To convert a url to a url record:',
        "  Put a urlcomponents' magnitude into the urlcomponents' dwstructsize.",
        '  Call "wininet.dll" "InternetCrackUrlA" with 0 and 0 and the urlcomponents\' whereabouts returning a number.',
        "  Convert the urlcomponents' lpszscheme and the urlcomponents' dwschemelength to the url record's scheme.",
        "  Convert the urlcomponents' lpszhostname and the urlcomponents' dwhostnamelength to the url record's host name.",
        "  Convert the urlcomponents' lpszurlpath and the urlcomponents' dwurlpathlength to the url record's path.",
        "  Convert the urlcomponents' lpszextrainfo and the urlcomponents' dwextrainfolength to the url record's extra.",
        "  Put the urlcomponents' nport into the url record's port number."
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines[0];

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.equal(caller.processes[0].kind, 'external');
  assert.deepEqual(
    caller.processes[0].argumentTypes.map(argument => argument.name),
    ['number', 'number', 'pointer']
  );
  assert.equal(caller.calls.length, 4);
  assert.ok(caller.calls.every(call =>
    call.target.name.normalizedName === 'convert'
  ));
  assert.deepEqual(
    caller.calls.flatMap(call =>
      call.fieldAccesses.map(access => access.target.name.name)
    ),
    [
      'lpszscheme',
      'dwschemelength',
      'scheme string',
      'lpszhostname',
      'dwhostnamelength',
      'host name string',
      'lpszurlpath',
      'dwurlpathlength',
      'path string',
      'lpszextrainfo',
      'dwextrainfolength',
      'extra string'
    ]
  );
});

test('accepts scalar values and scalar type operators as Call arguments', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A second is 1000 numbers.',
    'A pointer is a record.',
    'To test:',
    '  Call "example.dll" "Test" with 30 seconds and 30 seconds\' whereabouts.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const process = caller?.processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    process?.argumentTypes.map(type => type.normalizedName),
    ['seconds', 'pointer']
  );
});

test('resolves a numeric literal whereabouts operator in Call and routine arguments', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record with a number called first.',
    'A pointer is a record.',
    'To use a number:',
    '  Exit.',
    'To use a pointer:',
    '  Exit.',
    'To test:',
    '  Call "example.dll" "Test" with 2\'s whereabouts and 2\'s first.',
    '  Use 2\'s whereabouts.',
    '  Use 2\'s first.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const process = caller?.processes[0];
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(process?.argumentTypes[0].normalizedName, 'pointer');
  assert.equal(process?.argumentTypes[1].normalizedName, 'number');
  assert.deepEqual(
    caller?.calls.map(item => item.target?.parameters[0].type.normalizedName),
    ['pointer', 'number']
  );
  assert.ok(process?.fieldAccesses.some(access =>
    access.target.name?.normalizedName === 'first'
  ));
  assert.ok(caller?.calls.some(item =>
    item.fieldAccesses.some(access =>
      access.target.name?.normalizedName === 'first'
    )
  ));
  assert.equal(call?.target?.name.normalizedName, 'use');
});

test('resolves possessive fields on string literals in calls and routine calls', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A string is a record with a number called first.',
    'To use a number:',
    '  Exit.',
    'To test:',
    '  Call "example.dll" "Test" with "provider"\'s first.',
    '  Use "provider"\'s first.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const process = caller?.processes[0];
  const call = caller?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(process?.argumentTypes[0].normalizedName, 'number');
  assert.ok(process?.fieldAccesses.some(access =>
    access.target.name?.normalizedName === 'first'
  ));
  assert.equal(call?.target?.name.normalizedName, 'use');
  assert.equal(call?.arguments[0].name, '"provider"' + "'s first");
  assert.ok(call?.fieldAccesses.some(access =>
    access.target.name?.normalizedName === 'first'
  ));
});

test('does not split Call arguments on and inside hyphenated identifiers', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A module is a record with a number called handle.',
    'An and-mask is a record with a number called first.',
    'An xor-mask is a record with a number called first.',
    'To put a number into another number:',
    '  Exit.',
    'To test:',
    '  Put 0 into a module\'s handle.',
    '  Put 0 into an and-mask\'s first.',
    '  Put 0 into an xor-mask\'s first.',
    '  Call "user32.dll" "CreateCursor" with the module\'s handle and 0 and 0 and 32 and 32 and the and-mask\'s first and the xor-mask\'s first.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const process = caller?.processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    process?.arguments.map(argument => argument.name),
    [
      'the module\'s handle',
      '0',
      '0',
      '32',
      '32',
      'the and-mask\'s first',
      'the xor-mask\'s first'
    ]
  );
});

test('declares a local structure and resolves a possessive Call return destination', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A pair is a record with a number called x.',
    'To test:',
    '  Call "example.dll" "GetDeviceCaps" with 1 returning a pair\'s x.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const process = caller?.processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(process?.returnVariable?.name.normalizedName, 'pair');
  assert.equal(process?.returnVariable?.type.normalizedName, 'pair');
  assert.equal(process?.returnVariableIsReference, false);
  assert.deepEqual(
    process?.fieldAccesses.map(access => access.target.name?.normalizedName),
    ['x']
  );
  assert.ok(caller?.localVariables.some(variable =>
    variable.name.normalizedName === 'pair' &&
    variable.type.normalizedName === 'pair'
  ));
});

test('resolves a Call return reference to a local introduced by a whereabouts argument', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A pointer is a record.',
    'To test:',
    '  Call "kernel32.dll" "WriteFile" with a number\'s whereabouts and 0 returning the number.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const process = caller?.processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(process?.argumentTypes[0].normalizedName, 'pointer');
  assert.equal(process?.returnVariable?.name.normalizedName, 'number');
  assert.equal(process?.returnVariable?.type.normalizedName, 'number');
  assert.equal(process?.returnVariableIsReference, true);
  assert.ok(caller?.localVariables.some(variable =>
    variable.name.normalizedName === 'number' &&
    variable.type.normalizedName === 'number'
  ));
});

test('declares an implicit local from a plural possessive Call whereabouts argument', () => {
  const parsed = parseTypeDeclarations([
    'A canvas is a record.',
    'A bitmap canvas is a canvas.',
    'A pointer is a record.',
    'To normalize a canvas:',
    '  Exit.',
    'To test:',
    '  Call "example.dll" "GetCanvas" with a bitmap canvas\' whereabouts.',
    '  Normalize the bitmap canvas.',
    '  Call "example.dll" "Blit" with the bitmap canvas.'
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );
  const addressProcess = caller?.processes[0];
  const blitProcess = caller?.processes[1];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(addressProcess?.argumentTypes[0].normalizedName, 'pointer');
  assert.equal(blitProcess?.argumentTypes[0].normalizedName, 'bitmap canvas');
  assert.equal(caller?.calls[0].target?.name.normalizedName, 'normalize');
  assert.ok(caller?.localVariables.some(variable =>
    variable.name.normalizedName === 'bitmap canvas' &&
    variable.type.normalizedName === 'bitmap canvas'
  ));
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
    'To decide if an number is an other number:',
    '  Say yes.',
    'To put an number into an other number:',
    '  Exit.',
    'To put a string\'s char amount into an char amount:',
    '  Exit.'
  ].join('\n'));
  const declaration = computedField.routines.find(routine =>
    routine.computedField?.name.normalizedName === 'char amount'
  );
  assert.ok(declaration);
  assert.equal(declaration.computedField.valueType, undefined);

  const callerSource = [
    'To clean an string:',
    '  If the string\'s char amount is 0, exit.',
    '  Put 0 into the string\'s char amount.'
  ].join('\n');
  const catalog = {
    declarations: types.declarations,
    globalVariables: [],
    routines: computedField.routines
  };
  const parsed = parseTypeDeclarations(callerSource, catalog);
  const syntax = parseTypeDeclarationSyntax(callerSource);
  const routineRegion = syntax.regions.find(region =>
    region.kind === 'routine' && region.name === 'clean'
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
        'An date-time is an record.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To put a date-time\'s string into an string:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test:',
        '  Put the date-time\'s string into the string.'
      ].join('\n')
    }
  ]);
  const caller = documents[2].parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(documents[2].parsed.diagnostics, []);
  assert.ok(caller.computedFieldAccesses.some(access =>
    access.target.name.normalizedName ===
      'put a date-time\'s string' &&
    access.target.computedField?.structureType.normalizedName ===
      'date-time'
  ));
});

test('prefers a computed field owner over an abbreviated result parameter', () => {
  const parsed = parseTypeDeclarations([
    'A number is a record.',
    'A width is a number.',
    'A string is a record.',
    'A canvas is a record.',
    'A font is a record.',
    'The memory canvas is a canvas.',
    'The default font is a font.',
    'To get a width given a string and a canvas and a font:',
    '  Exit.',
    'To put a string\'s width into a number called string width:',
    '  Get the string width as a width given the string and the memory canvas and the default font.'
  ].join('\n'));
  const routine = parsed.routines.find(candidate =>
    candidate.name.normalizedName === "put a string's width"
  );
  const call = routine?.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call?.target?.name.normalizedName, 'get');
  assert.deepEqual(
    call?.arguments.map(argument => argument.name),
    [
      'the string width as a width',
      'the string',
      'the memory canvas',
      'the default font'
    ]
  );
  assert.ok(call?.variableAccesses?.some(access =>
    access.reference.name === 'string width' &&
    access.type.normalizedName === 'number'
  ));
  assert.ok(!call?.variableAccesses?.some(access =>
    access.reference.name === 'string'
  ));
});

test('resolves the computed field through the compatible nested field type', () => {
  const { documents } = createWorkspace([
    {
      name: 'types.plain',
      text: [
        'An number is an record.',
        'An spot is an number.',
        'An box is an record.',
        'An elipse is an record with an box.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To put a box\'s center into an spot:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'A shape is an record with an box.'
    },
    {
      name: 'caller.plain',
      text: [
        'To test an elipse and an spot called center spot:',
        '  Put the elipse\'s center into the spot.',
        '  Put the shape\'s center into the spot.'
      ].join('\n')
    }
  ]);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'test'
  );

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.equal(
    new Set(caller.computedFieldAccesses
      .filter(access => access.reference.name === 'center')
      .map(access => access.reference.range.start)).size,
    2
  );
  assert.ok(caller.computedFieldAccesses.every(access =>
    access.target.name.normalizedName === 'put a box\'s center' &&
    access.target.computedField?.structureType.normalizedName === 'box'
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
        '  An number called button.',
        'The value is an spot.'
      ].join('\n')
    },
    {
      name: 'computed-field.plain',
      text: [
        'To put the mouse\'s spot into an spot:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To decide if an spot is in the box:',
        '  Say yes.',
        'To test:',
        '  If the mouse\'s spot is in the box, exit.'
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
        'An coordinate is some twips.',
        'An pair is an record with',
        '  An number called X number and',
        '  An number called Y number.',
        'An spot is an pair with',
        '  An coordinate called coordinate X and',
        '  An coordinate called coordinate Y.',
        'An box is an record with',
        '  An coordinate called X1 coordinate and',
        '  An coordinate called Y1 coordinate and',
        '  An coordinate called X2 coordinate and',
        '  An coordinate called Y2 coordinate and',
        '  An spot called bottom-left corner.',
        'An height is an number.',
        'An width is an number.',
        'An X1 coordinate is an coordinate.',
        'An Y1 coordinate is an coordinate.',
        'An X2 coordinate is an coordinate.',
        'An Y2 coordinate is an coordinate.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: [
        'The tpi is some twips equal to 1440.',
        'The ppi is some twips.',
        'A tpp is some twips.',
        'A screen is an record with',
        '  An box,',
        '  An height called pixel height and',
        '  An width called pixel width.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To use an number:',
        '  Exit.',
        'To use an box:',
        '  Exit.',
        'To put an number:',
        '  Exit.',
        'To subtract an number from an pair:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To test:',
        '  Call "user32.dll" "GetSystemMetrics" with',
        '    0 [nIndex = SM_CXSCREEN]',
        '    Returning the screen\'s pixel width.',
        '  Call "user32.dll" "GetSystemMetrics" with',
        '    1 [nIndex = SM_CYSCREEN]',
        '    Returning the screen\'s pixel height.',
        '  Put the tpi dividided by the ppi into the tpp.',
        '  Put the screen\'s pixel width times the tpp into an width.',
        '  Put the screen\'s pixel height times the tpp into an height.',
        '  Use the screen\'s box.',
        '  Use the screen\'s pixel width.',
        '  Use the screen\'s pixel height.',
        '  Subtract the tpp from the screen\'s bottom-left corner.'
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
      'pixel width',
      'pixel height',
      'tpp',
      'screen',
      'box',
      'bottom-left corner'
    ].includes(reference.name)
  );

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.ok(calls.some(call =>
    call.target?.name.normalizedName === 'subtract' &&
    call.fieldAccesses?.some(access =>
      access.reference.name === 'bottom-left corner'
    )
  ));
  for (const [name, expectedCount] of [
    ['pixel width', 3],
    ['pixel height', 3],
    ['tpp', 4],
    ['screen', 8],
    ['box', 1],
    ['bottom-left corner', 1]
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
        'An coordinate is an number.',
        'An margin is an number.',
        'An spot is an record with',
        '  An coordinate called coordinate X and',
        '  An coordinate called coordinate Y.',
        'An box is an record with',
        '  An spot called canto superior esquerdo and',
        '  An spot called bottom-left corner.',
        'An text box is an record with',
        '  An box and',
        '  An margin.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The smallest number is an number.'
    },
    {
      name: 'routines.plain',
      text: [
        'To limit an number into an other number and an third number:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To limit the origin of an text box and an number:',
        '  Limit the text box\'s coordinate X into the smallest number and the text box\'s margin.',
        '  Limit the text box\'s coordinate Y into - the number and 0.'
      ].join('\n')
    }
  ];
  const { documents, index } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'limit the origin of'
  );
  const calls = caller?.calls.filter(call =>
    call.name.name.toLowerCase() === 'limit'
  ) ?? [];
  const references = getParsedReferences(documents[3].parsed).filter(reference =>
    reference.kind === 'routine' &&
    !reference.declaration &&
    sources[3].text.slice(reference.range.start, reference.range.end) === 'Limit'
  );

  assert.equal(
    documents[3].parsed.diagnostics.filter(diagnostic =>
      diagnostic.message.startsWith('No compatible routine found')
    ).length,
    0
  );
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'limit'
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
        'An receiver is an string.',
        'An email is an record with an receiver.'
      ].join('\n')
    },
    {
      name: 'variables.plain',
      text: 'The CRLF string is an string.'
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
        'To send using an email and an string called temp string:',
        '  Append "To: " then the email\'s receiver then the CRLF string into the temp string.',
        '  Append "Answer-To: " then the email\'s receiver then the CRLF string into the temp string.'
      ].join('\n')
    }
  ];
  const { documents } = createWorkspace(sources);
  const caller = documents[3].parsed.routines.find(routine =>
    routine.name.normalizedName === 'send using'
  );
  const calls = caller?.calls.filter(call =>
    sources[3].text.slice(call.name.range.start, call.name.range.end)
      .toLowerCase() === 'append'
  ) ?? [];

  assert.deepEqual(documents[3].parsed.diagnostics, []);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.target?.name.normalizedName === 'append' &&
    call.arguments.length === 2
  ));
});

test('resolves explicit put routine calls before assignment syntax', () => {
  const source = [
    'An pair is an record.',
    'An box is an record with',
    '  An coordinate called X1 coordinate,',
    '  An coordinate called Y1 coordinate,',
    '  An coordinate called X2 coordinate and',
    '  An coordinate called Y2 coordinate.',
    'An spot is an pair with',
    '  An coordinate called coordinate X and',
    '  An coordinate called coordinate Y.',
    'An coordinate is some twips.',
    'An twip is an number.',
    'An number is an record.',
    'To do something with an coordinate and an second coordinate into an spot:',
    '  exit.',
    'To foo a box\'s center and an spot:',
    '  do something with the box\'s coordinate x1 and the box\'s coordinate x2 into the spot.',
    'To put an coordinate and an second coordinate into an spot:',
    '  exit.',
    'To put a box\'s bottom line into an spot:',
    '  Put the box\'s X1 coordinate and the box\'s Y2 coordinate into the spot.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const caller = parsed.routines.find(routine =>
    routine.name.name.startsWith('foo')
  );
  const computedField = parsed.routines.find(routine => routine.computedField);

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(caller?.name.normalizedName, 'foo the center of'); // TODO: Change to 'foo the' <record name> 's center' once the parser supports it
  assert.deepEqual(
    caller?.parameters.map(parameter => parameter.type.normalizedName),
    ['box', 'spot']
  );
  assert.equal(caller?.calls[0].target?.name.name, 'do something with');
  assert.equal(computedField?.calls[0].target?.name.name, 'put');
});

test('resolves computed fields on a global thing-list', () => {
  const types = parseTypeDeclarations([
    'An pointer is an record.',
    'An thing record is an record.',
    'An thing is an pointer to an thing record.',
    'An string is an record.',
    'An stack item is an thing with an string called name.',
    'An number is an record.',
    'An count is an number.'
  ].join('\n'));
  const variables = parseTypeDeclarations(
    'The stack is some stack items.'
  );
  const source = [
    'To decide if an number is an other number:',
    '  Say yes.',
    'To decide if the stack has just one item over it:',
    '  If the stack\'s count is 1, say yes.',
    '  Say no.',
    'To put some things\'s count into an count:',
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
      .includes('stack\'s count')
  );
  assert.ok(conditionRegion);
  const incremental = resolveRoutineSyntaxRegions(
    source,
    syntax,
    [conditionRegion],
    catalog
  );
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'has just one item over it'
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
    'To calculate using an byte called value:',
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
        'An coordinate is an record.',
        'An box is an record with an name coordinate.'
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
    node.region.kind === 'type' && node.region.name === 'box'
  );
  const callRegion = aliasGraph.nodes.find(node =>
    node.region.kind === 'routine' && node.region.name === 'test'
  );
  assert.ok(aliasRegion);
  assert.ok(callRegion);
  const typeImpact = aliasGraph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'coordinate' }]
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
    { name: 'unresolved.plain', text: 'An session is an missing account.' }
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
    [{ kind: 'type', normalizedName: 'missing account' }]
  );
  assert.ok(addedTypeImpact.has(unresolved.uri));

  const graph = new DeclarationDependencyGraph(documents);
  const unresolvedRegion = graph.getRegions(unresolved.uri).find(region =>
    region.region.kind === 'type'
  );
  const addedTypeRegions = graph.getAffectedRegionsForDeclarationChanges(
    directory,
    [{ kind: 'type', normalizedName: 'missing account' }]
  );
  assert.ok(graph.unresolvedReferenceCount > 0);
  assert.ok(unresolvedRegion);
  assert.ok(addedTypeRegions.has(unresolvedRegion.id));
});

test('propagates rename impact through resolved and unresolved dependencies', () => {
  const { documents, index } = createWorkspace([
    { name: 'types.plain', text: 'An person is an record.' },
    { name: 'derived.plain', text: 'An client is an person.' },
    { name: 'consumer.plain', text: 'An client order is an client.' },
    { name: 'unresolved.plain', text: 'An session is an missing account.' },
    { name: 'unrelated.plain', text: 'An word is an byte.' }
  ]);
  const [types, derived, consumer, unresolved, unrelated] = documents;
  const affected = index.getAffectedDocumentsForDeclarationChanges(
    types.uri,
    directory,
    [
      { kind: 'type', normalizedName: 'person' },
      { kind: 'type', normalizedName: 'missing account' }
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
        'An location is an record.',
        'An rectangle is an record.'
      ].join('\n')
    },
    {
      name: 'consumer.plain',
      text: [
        'To do something with an rectangle:',
        '  Push the missing value.',
        '  Put the rectangle\'s diameter into an location.',
        '  Call the missing routine.'
      ].join('\n')
    }
  ]);
  const consumer = documents[1];
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('Unknown variable "missing value"')
  ));
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('Unknown structure field access')
  ));
  assert.ok(consumer.parsed.diagnostics.some(diagnostic =>
    diagnostic.message.startsWith('No compatible routine found')
  ));

  const addedDeclarationUri = `${directory}/new-declarations.plain`;
  const impacts = [
    { kind: 'variable', normalizedName: 'missing value' },
    { kind: 'field', normalizedName: 'diameter', normalizedContainer: 'rectangle' },
    { kind: 'routine', normalizedName: 'missing routine' }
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
    'To run:',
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
    { name: 'first.plain', text: 'An first is an other.' },
    { name: 'second.plain', text: 'An other is an first.' }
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
    'An thing is an pointer to an thing record.',
    'An thing record is an record.',
    'An verse is an thing.',
    'An picture is an thing.',
    'A picture is an picture.',
    'An catalog is an thing.',
    'A reference is an catalog.',
    'To free:',
    '  Destroy the reference.',
    'To make algumas alocações:',
    '  Allocate memory for an verse.',
    '  Allocate memory for the picture.',
    'To close the área of transferência:',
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
        'An spot pointer is an pointer to an spot.',
        'An vertice amount is an number.',
        'An vertice group is an record with',
        '  An vertice amount and',
        '  An spot pointer.',
        'An vertice record is an pointer to an vertice group.',
        'An thing record is an record.',
        'An thing is an pointer to an thing record.',
        'An vertex is an thing.',
        'An polygon is an thing with some vertices.'
      ].join('\n')
    },
    {
      name: 'routines.plain',
      text: [
        'To create an vertice record using some vertices:',
        '  Exit.'
      ].join('\n')
    },
    {
      name: 'caller.plain',
      text: [
        'To create an hRgn using an polygon:',
        '  Create an vertice record using the polygon\'s vertices.',
        '  Create an vertice record with the polygon\'s vertices.',
        '  Call "gdi32.dll" "LPtoDP" with',
        '    The vertice record\'s spot pointer [lppt] and',
        '    The vertice record\'s vertice amount [c].',
        '  Call "gdi32.dll" "CreatePolygonRgn" with',
        '    The vertice record\'s spot pointer [*pptl] and',
        '    The vertice record\'s vertice amount [cPoint] and',
        '    2 [iMode = WINDING]',
        '  Returning the hRgn.',
        '  Destroy the vertice record.'
      ].join('\n')
    }
  ]);
  const parsed = documents[2].parsed;
  const caller = parsed.routines[0];
  const processes = caller.processes;
  const deallocation = caller.memoryDeallocations[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(caller.localVariables.some(variable =>
    variable.name.normalizedName === 'vertice record' &&
    variable.type.normalizedName === 'vertice record'
  ));
  assert.equal(processes.length, 2);
  assert.deepEqual(
    processes.map(process =>
      process.fieldAccesses.map(access => access.target.name.name)
    ),
    [
      ['spot pointer', 'vertice amount'],
      ['spot pointer', 'vertice amount']
    ]
  );
  assert.equal(deallocation.type.normalizedName, 'vertice record');
});

test('resolves expressions in external process arguments', () => {
  const source = [
    'An number is an record.',
    'An string is an record.',
    'An font is an record with an number called height.',
    'A font is an font.',
    'A message is "olá".',
    'To test:',
    '  Call "lib.dll" "func" with',
    '   - The font\'s height plus 2 minus 1 times 3 divided by 4 and',
    '     The message then "!" then "?" and',
    '     - The font\'s height.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const process = parsed.routines[0].processes[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(
    process.arguments.map(argument => argument.name),
    [
      '- The font\'s height plus 2 minus 1 times 3 divided by 4',
      'The message then "!" then "?"',
      '- The font\'s height'
    ]
  );
  assert.deepEqual(
    process.argumentTypes.map(type => type.name),
    ['fraction', 'string', 'number']
  );
  assert.ok(process.fieldAccesses.some(access =>
    access.target.name.name === 'height'
  ));
});

test('resolves numeric concatenation as one routine argument', () => {
  const declarations = [
    'An number is an record.',
    'An string is an record.',
    'An report is an string.'
  ];
  const conversion = [
    'To put an number into an string;',
    'To convert an number into an string:',
    '  Exit.'
  ];
  const reportRoutines = [
    'To debug using an report:',
    '  Exit.',
    'To debug using an number and an other number:',
    '  Debug using the number then ", " then the other number.',
    '  Exit.'
  ];
  const parsed = parseTypeDeclarations([
    ...declarations,
    ...conversion,
    ...reportRoutines
  ].join('\n'));
  const caller = parsed.routines.find(routine =>
    routine.name.normalizedName === 'debug using' &&
    routine.parameters.length === 2
  );
  const call = caller.calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target.name.normalizedName, 'debug using');
  assert.deepEqual(
    call.target.parameters.map(parameter => parameter.type.normalizedName),
    ['report']
  );
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    ['the number then ", " then the other number']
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
    'An box is an record.',
    'An font box is an box.',
    'An font definition is an record with an font box.',
    'An string is an record.',
    'An PDF object is an record.'
  ];
  const appendRoutine = [
    'To append an string into an PDF object:',
    '  Exit.'
  ];
  const conversion = [
    'To convert an box into an string:',
    '  Exit.'
  ];
  const callerRoutine = [
    'To test an font definition and an PDF object:',
    '  Append "/FontBBox [" then the font definition\'s font box then "]" into the PDF object.'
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
    '"/FontBBox [" then the font definition\'s font box then "]"',
    'the PDF object'
  ]);
  assert.ok(call?.fieldAccesses?.some(access =>
    access.target.name.name === 'font box'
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

test('keeps string concatenation together in a multi-parameter routine call', () => {
  const source = [
    'A byte is a record.',
    'A pointer is a record with 4 bytes.',
    'A byte pointer is a pointer to a byte.',
    'A string is a record with a first byte pointer and a last byte pointer.',
    'A locus is a byte pointer.',
    'A parameter is a record with a string called name and a locus.',
    'To abort with a string and a byte pointer:',
    '  Exit.',
    'To compile a parameter:',
    '  Abort with "Dude, you already have a parameter called \'" then the parameter\'s name then "\'." and the parameter\'s locus.'
  ].join('\n');
  const parsed = parseTypeDeclarations(source);
  const call = parsed.routines[1].calls[0];

  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(call.target, parsed.routines[0]);
  assert.equal(call.arguments.length, 2);
  assert.match(call.arguments[0].name, / then /u);
  assert.equal(call.arguments[1].name, "the parameter's locus");
});

test('resolves unary negative expressions in every routine argument position', () => {
  const source = [
    'An number is an record.',
    'The value is 1.',
    'To use an number called first and an number called other and an number called third:',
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
    'An twip amount is some twips.',
    'The twips are some twips.',
    'An byte is an number.',
    'Some bytes are some bytes.',
    'To move an number using some numbers: Exit.',
    'To move an number using some twips: Exit.',
    'To move an number using some bytes: Exit.',
    'To test:',
    '  Move 1 using the twips.',
    '  Move 1 using - the twips.',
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
    candidatesFor('Move 1 using - the twips'),
    candidatesFor('Move 1 using the twips')
  );
});

test('resolves slash-containing names and slash-separated fractions', () => {
  const source = [
    'An number is an record.',
    'An twip is an number.',
    'An fraction is an number.',
    'The tpp is some twips.',
    'The numerator is an number.',
    'The denominator is an number.',
    'An box is an record.',
    'The box is an box.',
    'The second fraction is an fraction.',
    'To adjust an box using an number and an other number and an third number and an fourth number:',
    '  Exit.',
    'To use an fraction:',
    '  Exit.',
    'To test:',
    '  Adjust the box using 0 and the tpp and 0 and - the tpp.',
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
  assert.equal(call.target.name.normalizedName, 'adjust');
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
    'the tpp'
  );
  assert.deepEqual(
    call.arguments.map(argument => argument.name),
    [
      'the box',
      '0',
      'the tpp',
      '0',
      '- the tpp'
    ]
  );
  assert.ok(call.variableAccesses.some(access =>
    access.reference.name === 'tpp'
  ));
});

test('resolves internal function pointers through nested pointer fields', () => {
  const source = [
    'An pointer is an record with 4 bytes.',
    'To finalize an talker:',
    '  Call the talker\'s VTable\'s Release with the talker.',
    'An talker is an pointer to an talker object.',
    'An talker object is an record with an VTable handle called VTable.',
    'An VTable handle is an pointer to an talker VTable.',
    'An talker VTable is an record with an pointer called Release.'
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
    'An IStream VTable is an pointer to an IStream VTable record.',
    '  An IStream VTable record is an record with',
    '    An pointer called Release.',
    'To free an IStream:',
    '  Call the IStream\'s VTable\'s Release with the IStream.'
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
    'An unsigned byte is an byte.',
    'An sequence is an record.',
    'An word is an record.',
    'An count is an word.',
    'An number is an unsigned byte.',
    'The value is an number.',
    'A sequence is an sequence.',
    'To call:',
    '  Intel $ff.',
    '  Push the value.'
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
    'An substring is an string.',
    'The substring is an substring.',
    'The segment is an substring.',
    'An number is an record.',
    'The value is an number.',
    'To do something:',
    '  If the segment is equal to the substring,',
    '    exit.',
    '  Put -1 plus +2 into the value.',
    'To decide if an string is equal to an second string:',
    '  Say yes.'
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
    'the segment is equal to the substring'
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
    'then'
  ];
  const source = [
    'The number is an byte.',
    'To calculate:',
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
    'To calculate using an byte called value:',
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
    '    If also nil,',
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
    '  Put "before" into an string called before.',
    '  Loop.',
    '    Put "inside" into an string called inside.',
    '    If valid, repeat.',
    '    Break.',
    '  Repeat.',
    '  Put "after" into an string called after.',
    'To decide if valid:',
    '  Say yes.'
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
    'Loop.\n    Put "inside" into an string called inside.\n' +
      '    If valid, repeat.\n    Break.\n  Repeat'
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
      statementText(statement) === 'repeat'));
  const outerStatements = routineBody.childIds
    .map(childId => analysis.nodes.get(childId))
    .filter(node => node.kind === 'statement');
  assert.ok(outerStatements.some(statement =>
    statementText(statement).startsWith('Put "before"')
  ));
  assert.ok(outerStatements.some(statement =>
    statementText(statement).startsWith('Put "after"')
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
    '  If valid, repeat.',
    '  Put 1 plus 2 into an amount.',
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
    '  Put 1 plus 2 into an amount.'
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
    '    Put 1 plus 2 into an amount.',
    '    Loop.',
    '      Put 3 plus 4 into an amount.',
    '    Repeat.',
    '    Put 5 plus 6 into an amount.',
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
