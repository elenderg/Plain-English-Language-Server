"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TypeSymbolTable = exports.GlobalVariableSymbolTable = exports.RoutineSymbolTable = void 0;
exports.getParserRegionKey = getParserRegionKey;
exports.normalizeTypeName = normalizeTypeName;
exports.parseTypeDeclarationSyntax = parseTypeDeclarationSyntax;
exports.parseTypeDeclarationRegion = parseTypeDeclarationRegion;
exports.resolveRoutineSyntaxRegions = resolveRoutineSyntaxRegions;
exports.parseTypeDeclarations = parseTypeDeclarations;
exports.resolveTypeDeclarationSyntax = resolveTypeDeclarationSyntax;
exports.getRoutineStatementWorkItems = getRoutineStatementWorkItems;
exports.resolveRoutineStatementWorkItem = resolveRoutineStatementWorkItem;
exports.resolveRoutineCandidateTypes = resolveRoutineCandidateTypes;
exports.createWorkspaceRoutineCandidates = createWorkspaceRoutineCandidates;
exports.findRoutineDeclarationAtOffset = findRoutineDeclarationAtOffset;
exports.findRoutineFieldAtOffset = findRoutineFieldAtOffset;
exports.findTypeDefinitionReferenceAtOffset = findTypeDefinitionReferenceAtOffset;
exports.findTypeDeclarationBaseAtOffset = findTypeDeclarationBaseAtOffset;
exports.findTypeReferenceAtOffset = findTypeReferenceAtOffset;
exports.invalidateParsedDocumentReferences = invalidateParsedDocumentReferences;
exports.getParsedReferences = getParsedReferences;
const plural_1 = __importDefault(require("./plural"));
const node_perf_hooks_1 = require("node:perf_hooks");
const node_util_1 = require("node:util");
const enableGlobalVariableAbbreviations = false;
function getParserRegionKey(region, occurrence = 0) {
    return `${region.kind}\u0000${region.fingerprint}\u0000${occurrence}`;
}
class RoutineSymbolTable {
    routines = new Map();
    constructor(declarations = []) {
        for (const declaration of declarations) {
            for (const name of routineNames(declaration)) {
                this.routines.set(routineNameKey(name), declaration);
            }
        }
    }
    lookup(name) {
        const qualifier = findTrailingParentheticalQualifier(name, 0, name.length);
        const baseName = name.slice(0, qualifier?.start ?? name.length);
        return this.routines.get(`${normalizeRoutineName(baseName)}${qualifier?.text ?? ''}`);
    }
    get entries() {
        return [...new Set(this.routines.values())];
    }
}
exports.RoutineSymbolTable = RoutineSymbolTable;
class GlobalVariableSymbolTable {
    symbols = new Map();
    constructor(declarations = []) {
        for (const declaration of declarations) {
            const key = declaration.name.normalizedName;
            if (!this.symbols.has(key)) {
                this.symbols.set(key, {
                    name: declaration.name.name,
                    normalizedName: key,
                    typeName: declaration.type?.name ?? declaration.inferredTypeName,
                    type: declaration.type,
                    declaration
                });
            }
        }
    }
    lookup(name) {
        return this.symbols.get(normalizeTypeName(name));
    }
    get entries() {
        return [...this.symbols.values()];
    }
}
exports.GlobalVariableSymbolTable = GlobalVariableSymbolTable;
class TypeSymbolTable {
    symbols = new Map();
    names = new Map();
    symbolsByPluralName = new Map();
    symbolEntries;
    scalarTypeNames = [];
    inheritanceEntryTimes = new Map();
    inheritanceExitTimes = new Map();
    inheritanceDepths = new Map();
    scaleResolutionStates = new Map();
    constructor(declarations = [], onDependencyProfile, onDependencyProgress) {
        this.addPrimitive('byte', false);
        this.addPrimitive('record', false);
        for (const declaration of declarations) {
            const key = declaration.name.normalizedName;
            if (!this.symbols.has(key)) {
                const symbol = {
                    name: declaration.name.name,
                    normalizedName: key,
                    pluralName: pluralizeTypeName(declaration.name.name),
                    kind: 'derived',
                    isScalar: false,
                    scale: '0/1',
                    baseType: declaration.baseType,
                    pointedType: declaration.pointedType,
                    fields: declaration.fields,
                    scalarFactor: declaration.scalarFactor,
                    declaration
                };
                this.symbols.set(key, symbol);
            }
        }
        for (const symbol of this.symbols.values()) {
            this.names.set(symbol.normalizedName, symbol);
        }
        for (const symbol of this.symbols.values()) {
            this.addName(symbol.pluralName, symbol);
        }
        this.symbolEntries = [...this.symbols.values()];
        this.buildInheritanceIndex();
        const dependencyStartedAt = onDependencyProfile || onDependencyProgress
            ? node_perf_hooks_1.performance.now()
            : 0;
        onDependencyProgress?.('start');
        for (const symbol of this.symbolEntries) {
            this.resolveScale(symbol);
        }
        this.indexResolvedTypeNames();
        if (onDependencyProfile || onDependencyProgress) {
            const dependencyFinishedAt = node_perf_hooks_1.performance.now();
            const durationMs = dependencyFinishedAt - dependencyStartedAt;
            onDependencyProfile?.(durationMs, dependencyStartedAt, dependencyFinishedAt);
            onDependencyProgress?.('finish', durationMs);
        }
    }
    lookup(name) {
        return this.names.get(normalizeTypeName(name));
    }
    getBaseTypeDistance(actualName, expectedName) {
        const expected = this.lookup(expectedName);
        let actual = this.lookup(actualName);
        if (!expected || !actual) {
            return undefined;
        }
        const actualEntry = this.inheritanceEntryTimes.get(actual);
        if (actualEntry !== undefined) {
            const expectedEntry = this.inheritanceEntryTimes.get(expected);
            if (expectedEntry === undefined) {
                return undefined;
            }
            const actualExit = this.inheritanceExitTimes.get(actual);
            const expectedExit = this.inheritanceExitTimes.get(expected);
            const actualDepth = this.inheritanceDepths.get(actual);
            const expectedDepth = this.inheritanceDepths.get(expected);
            if (expectedEntry <= actualEntry &&
                actualExit !== undefined &&
                expectedExit !== undefined &&
                actualExit <= expectedExit &&
                actualDepth !== undefined &&
                expectedDepth !== undefined) {
                return actualDepth - expectedDepth;
            }
            return undefined;
        }
        const visited = new Set();
        let distance = 0;
        while (actual && !visited.has(actual)) {
            if (actual === expected) {
                return distance;
            }
            visited.add(actual);
            actual = actual.baseType ? this.lookup(actual.baseType.name) : undefined;
            distance++;
        }
        return undefined;
    }
    get entries() {
        return this.symbolEntries;
    }
    getPluralMatches(name) {
        return this.symbolsByPluralName.get(normalizeTypeName(name)) ?? [];
    }
    get scalarNames() {
        return this.scalarTypeNames;
    }
    addPrimitive(name, isScalar) {
        const symbol = {
            name,
            normalizedName: normalizeTypeName(name),
            pluralName: pluralizeTypeName(name),
            kind: 'primitive',
            isScalar,
            scale: isScalar ? '1/1' : '0/1'
        };
        this.symbols.set(symbol.normalizedName, symbol);
        this.addName(symbol.normalizedName, symbol);
        this.addName(symbol.pluralName, symbol);
    }
    addName(name, symbol) {
        const key = normalizeTypeName(name);
        if (!this.names.has(key)) {
            this.names.set(key, symbol);
        }
    }
    indexResolvedTypeNames() {
        const scalarNames = [];
        for (const symbol of this.symbolEntries) {
            const pluralKey = normalizeTypeName(symbol.pluralName);
            const pluralSymbols = this.symbolsByPluralName.get(pluralKey) ?? [];
            pluralSymbols.push(symbol);
            this.symbolsByPluralName.set(pluralKey, pluralSymbols);
            if (symbol.isScalar) {
                scalarNames.push(symbol.name, symbol.pluralName);
            }
        }
        this.scalarTypeNames = scalarNames.sort((first, second) => second.length - first.length);
    }
    buildInheritanceIndex() {
        const children = new Map();
        const roots = [];
        for (const symbol of this.symbols.values()) {
            const parent = symbol.declaration
                ? this.lookup(symbol.declaration.baseType.name)
                : undefined;
            if (!parent) {
                roots.push(symbol);
                continue;
            }
            const parentChildren = children.get(parent);
            if (parentChildren) {
                parentChildren.push(symbol);
            }
            else {
                children.set(parent, [symbol]);
            }
        }
        let timestamp = 0;
        for (const root of roots) {
            if (this.inheritanceEntryTimes.has(root)) {
                continue;
            }
            this.inheritanceEntryTimes.set(root, ++timestamp);
            this.inheritanceDepths.set(root, 0);
            const stack = [{ symbol: root, nextChild: 0 }];
            while (stack.length > 0) {
                const frame = stack[stack.length - 1];
                const descendants = children.get(frame.symbol);
                if (descendants && frame.nextChild < descendants.length) {
                    const child = descendants[frame.nextChild++];
                    if (this.inheritanceEntryTimes.has(child)) {
                        continue;
                    }
                    this.inheritanceEntryTimes.set(child, ++timestamp);
                    this.inheritanceDepths.set(child, this.inheritanceDepths.get(frame.symbol) + 1);
                    stack.push({ symbol: child, nextChild: 0 });
                }
                else {
                    this.inheritanceExitTimes.set(frame.symbol, ++timestamp);
                    stack.pop();
                }
            }
        }
    }
    resolveScale(symbol) {
        if (symbol.kind === 'primitive') {
            return symbol.isScalar;
        }
        const state = this.scaleResolutionStates.get(symbol);
        if (state === 'resolved') {
            return true;
        }
        if (state === 'failed' || state === 'resolving') {
            return false;
        }
        const path = [];
        const baseTypes = [];
        let current = symbol;
        let baseIsScalar = false;
        while (true) {
            if (current.kind === 'primitive') {
                baseIsScalar = current.isScalar;
                break;
            }
            const currentState = this.scaleResolutionStates.get(current);
            if (currentState === 'resolved') {
                baseIsScalar = true;
                break;
            }
            if (currentState === 'failed' || currentState === 'resolving') {
                break;
            }
            const declaration = current.declaration;
            if (!declaration) {
                this.scaleResolutionStates.set(current, 'failed');
                break;
            }
            const baseType = this.lookup(declaration.baseType.name);
            if (!baseType) {
                this.scaleResolutionStates.set(current, 'failed');
                break;
            }
            if (isNumberTypeName(declaration.baseType.name) &&
                current.scalarFactor !== undefined) {
                const [factorNumerator, factorDenominator] = parseFraction(current.scalarFactor);
                current.scale = formatFraction(factorNumerator, factorDenominator);
                current.isScalar = true;
                current.kind = 'scalar';
                this.scaleResolutionStates.set(current, 'resolved');
                baseIsScalar = true;
                break;
            }
            this.scaleResolutionStates.set(current, 'resolving');
            path.push(current);
            baseTypes.push(baseType);
            current = baseType;
        }
        if (!baseIsScalar) {
            for (const unresolved of path) {
                this.scaleResolutionStates.set(unresolved, 'failed');
            }
            return false;
        }
        for (let index = path.length - 1; index >= 0; index--) {
            const resolved = path[index];
            const baseType = baseTypes[index];
            const [baseNumerator, baseDenominator] = parseFraction(baseType.scale);
            const [factorNumerator, factorDenominator] = parseFraction(resolved.scalarFactor ?? '1/1');
            resolved.scale = formatFraction(baseNumerator * factorNumerator, baseDenominator * factorDenominator);
            resolved.isScalar = true;
            resolved.kind = 'scalar';
            this.scaleResolutionStates.set(resolved, 'resolved');
        }
        return true;
    }
}
exports.TypeSymbolTable = TypeSymbolTable;
function isNumberTypeName(name) {
    const normalizedName = normalizeTypeName(name);
    return normalizedName === 'number' || normalizedName === normalizeTypeName((0, plural_1.default)('number'));
}
let activeRoutineResolutionProfileCounters;
let activeRoutineCallResolutionCaches;
let preferMostSpecificRoutineCandidates = true;
function createRoutineResolutionProfileCounters() {
    const helper = () => ({
        calls: 0,
        totalMs: 0,
        maxMs: 0,
        recursiveCalls: 0,
        maxDepth: 0,
        depth: 0
    });
    return {
        statementsVisited: 0,
        nameMatchSearches: 0,
        nameSpanChecks: 0,
        nameCandidateChecks: 0,
        nameCandidatesSkippedByQualifier: 0,
        nameNormalizationCalls: 0,
        nameNormalizationCacheHits: 0,
        nameNormalizationCacheMisses: 0,
        callAttempts: 0,
        callsResolved: 0,
        callsUnresolved: 0,
        nameIndexLookups: 0,
        nameIndexCacheHits: 0,
        nameIndexCacheMisses: 0,
        nameCandidatesExamined: 0,
        maxCandidatesPerCall: 0,
        parsedArgumentsCacheHits: 0,
        parsedArgumentsCacheMisses: 0,
        returnMarkerCacheHits: 0,
        returnMarkerCacheMisses: 0,
        separatorNormalizationCacheHits: 0,
        separatorNormalizationCacheMisses: 0,
        articleRangeCacheHits: 0,
        articleRangeCacheMisses: 0,
        parameterSeparatedArgumentsCacheHits: 0,
        parameterSeparatedArgumentsCacheMisses: 0,
        routineExpressionParseCacheHits: 0,
        routineExpressionParseCacheMisses: 0,
        candidatesReachingArgumentEvaluation: 0,
        candidatesRejectedByArticleLiteral: 0,
        expressionTypeResolutions: 0,
        expressionOperandResolutions: 0,
        expressionOperandCacheHits: 0,
        expressionOperandCacheMisses: 0,
        argumentTypeCache: createRoutineArgumentTypeCacheMetrics(),
        slowestCalls: [],
        helpers: {
            processRoutineStatement: helper(),
            parseConditionalBlock: helper(),
            resolveBooleanCondition: helper(),
            resolveRoutineCall: helper(),
            hasArticleBeforeScalarLiteral: helper(),
            splitRoutineArguments: helper(),
            splitRoutineArgumentsUsingParameterSeparators: helper(),
            splitScalarRoutineArguments: helper(),
            getRoutineArgumentSeparatorMatch: helper(),
            diagnoseUnresolvedRoutineCall: helper(),
            resolveRoutineArgumentType: helper(),
            resolveRoutineExpressionType: helper(),
            parseRoutineExpression: helper(),
            resolveStructureFieldAccess: helper(),
            findStructureAccessMarkers: helper(),
            findNestedStructureFields: helper()
        }
    };
}
function createRoutineArgumentTypeCacheMetrics() {
    return {
        inferenceCalls: 0,
        hits: 0,
        misses: 0,
        cacheTimeMs: 0,
        effectReplayMs: 0,
        replayedFieldAccesses: 0,
        replayedVariableAccesses: 0,
        replayedComputedFieldAccesses: 0,
        replayedDiagnostics: 0
    };
}
function startRoutineResolutionHelper(name) {
    const counters = activeRoutineResolutionProfileCounters;
    if (!counters) {
        return undefined;
    }
    const helper = counters.helpers[name];
    helper.calls++;
    if (helper.depth > 0) {
        helper.recursiveCalls++;
    }
    helper.depth++;
    helper.maxDepth = Math.max(helper.maxDepth, helper.depth);
    const call = counters.currentCall;
    if (call) {
        let callHelper = call.helpers.get(name);
        if (!callHelper) {
            callHelper = {
                calls: 0,
                totalMs: 0,
                maxMs: 0,
                recursiveCalls: 0,
                maxDepth: 0,
                depth: 0
            };
            call.helpers.set(name, callHelper);
        }
        callHelper.calls++;
        if (callHelper.depth > 0) {
            callHelper.recursiveCalls++;
        }
        callHelper.depth++;
        callHelper.maxDepth = Math.max(callHelper.maxDepth, callHelper.depth);
    }
    return node_perf_hooks_1.performance.now();
}
function finishRoutineResolutionHelper(name, startedAt, range) {
    if (startedAt === undefined) {
        return;
    }
    const counters = activeRoutineResolutionProfileCounters;
    if (!counters) {
        return;
    }
    const helper = counters.helpers[name];
    const durationMs = node_perf_hooks_1.performance.now() - startedAt;
    helper.depth--;
    helper.totalMs += durationMs;
    if (durationMs > helper.maxMs) {
        helper.maxMs = durationMs;
        helper.maxRangeStart = range?.start;
        helper.maxRangeEnd = range?.end;
    }
    const call = counters.currentCall;
    const callHelper = call?.helpers.get(name);
    if (callHelper) {
        callHelper.depth--;
        callHelper.totalMs += durationMs;
        if (durationMs > callHelper.maxMs) {
            callHelper.maxMs = durationMs;
        }
    }
}
function profileRoutineResolutionHelper(name, range, operation) {
    const startedAt = startRoutineResolutionHelper(name);
    try {
        return operation();
    }
    finally {
        finishRoutineResolutionHelper(name, startedAt, range);
    }
}
function createRoutineCallResolutionProfileCounters(range) {
    return {
        rangeStart: range.start,
        rangeEnd: range.end,
        normalizedName: '',
        durationMs: 0,
        resolved: false,
        candidatesExamined: 0,
        candidatesRejectedNoParameters: 0,
        candidatesRejectedByWhitespace: 0,
        candidatesRejectedByQualifier: 0,
        candidatesReachingArgumentEvaluation: 0,
        candidatesRejectedByArticleLiteral: 0,
        candidatesRejectedByArgumentCount: 0,
        candidatesRejectedBySeparatorMismatch: 0,
        candidatesRejectedByTypeCompatibility: 0,
        articleRangeCacheHits: 0,
        articleRangeCacheMisses: 0,
        parameterSeparatedArgumentsCacheHits: 0,
        parameterSeparatedArgumentsCacheMisses: 0,
        routineExpressionParseCacheHits: 0,
        routineExpressionParseCacheMisses: 0,
        expressionTypeResolutions: 0,
        expressionOperandResolutions: 0,
        expressionOperandCacheHits: 0,
        expressionOperandCacheMisses: 0,
        argumentTypeCache: createRoutineArgumentTypeCacheMetrics(),
        slowestCandidates: [],
        helpers: new Map()
    };
}
function summarizeRoutineResolutionHelper(helper) {
    return {
        calls: helper.calls,
        totalMs: helper.totalMs,
        maxMs: helper.maxMs,
        recursiveCalls: helper.recursiveCalls,
        maxDepth: helper.maxDepth,
        maxRangeStart: helper.maxRangeStart,
        maxRangeEnd: helper.maxRangeEnd
    };
}
function summarizeRoutineCallResolutionProfile(counters) {
    const helpers = {};
    for (const [name, helper] of counters.helpers) {
        helpers[name] = summarizeRoutineResolutionHelper(helper);
    }
    return {
        rangeStart: counters.rangeStart,
        rangeEnd: counters.rangeEnd,
        normalizedName: counters.normalizedName,
        durationMs: counters.durationMs,
        resolved: counters.resolved,
        candidatesExamined: counters.candidatesExamined,
        candidatesRejectedNoParameters: counters.candidatesRejectedNoParameters,
        candidatesRejectedByWhitespace: counters.candidatesRejectedByWhitespace,
        candidatesRejectedByQualifier: counters.candidatesRejectedByQualifier,
        candidatesReachingArgumentEvaluation: counters.candidatesReachingArgumentEvaluation,
        candidatesRejectedByArticleLiteral: counters.candidatesRejectedByArticleLiteral,
        candidatesRejectedByArgumentCount: counters.candidatesRejectedByArgumentCount,
        candidatesRejectedBySeparatorMismatch: counters.candidatesRejectedBySeparatorMismatch,
        candidatesRejectedByTypeCompatibility: counters.candidatesRejectedByTypeCompatibility,
        articleRangeCacheHits: counters.articleRangeCacheHits,
        articleRangeCacheMisses: counters.articleRangeCacheMisses,
        parameterSeparatedArgumentsCacheHits: counters.parameterSeparatedArgumentsCacheHits,
        parameterSeparatedArgumentsCacheMisses: counters.parameterSeparatedArgumentsCacheMisses,
        routineExpressionParseCacheHits: counters.routineExpressionParseCacheHits,
        routineExpressionParseCacheMisses: counters.routineExpressionParseCacheMisses,
        expressionTypeResolutions: counters.expressionTypeResolutions,
        expressionOperandResolutions: counters.expressionOperandResolutions,
        expressionOperandCacheHits: counters.expressionOperandCacheHits,
        expressionOperandCacheMisses: counters.expressionOperandCacheMisses,
        argumentTypeCache: { ...counters.argumentTypeCache },
        slowestCandidates: [...counters.slowestCandidates],
        helpers
    };
}
function recordSlowRoutineCandidate(profile, nameMatch, candidateIndex, parameters, argumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, durationMs, rejectedAt) {
    if (!profile ||
        (profile.slowestCandidates.length === 5 &&
            durationMs <= profile.slowestCandidates[4].durationMs)) {
        return;
    }
    profile.slowestCandidates.push({
        candidateIndex,
        routineName: nameMatch.name.name,
        parameterTypes: parameters.map(parameter => parameter.type.name),
        argumentCount,
        argumentSplittingMs,
        argumentTypeResolutionMs,
        expressionResolutionMs,
        durationMs,
        rejectedAt
    });
    profile.slowestCandidates.sort((first, second) => second.durationMs - first.durationMs);
    if (profile.slowestCandidates.length > 5) {
        profile.slowestCandidates.pop();
    }
}
function recordSlowRoutineCall(counters, call) {
    if (counters.slowestCalls.length === 10 &&
        call.durationMs <= counters.slowestCalls[9].durationMs) {
        return;
    }
    counters.slowestCalls.push(summarizeRoutineCallResolutionProfile(call));
    counters.slowestCalls.sort((first, second) => second.durationMs - first.durationMs);
    if (counters.slowestCalls.length > 10) {
        counters.slowestCalls.pop();
    }
}
function summarizeRoutineResolutionProfile(counters) {
    return {
        callAttempts: counters.callAttempts,
        callsResolved: counters.callsResolved,
        callsUnresolved: counters.callsUnresolved,
        nameIndexLookups: counters.nameIndexLookups,
        nameIndexCacheHits: counters.nameIndexCacheHits,
        nameIndexCacheMisses: counters.nameIndexCacheMisses,
        nameCandidatesExamined: counters.nameCandidatesExamined,
        maxCandidatesPerCall: counters.maxCandidatesPerCall,
        parsedArgumentsCacheHits: counters.parsedArgumentsCacheHits,
        parsedArgumentsCacheMisses: counters.parsedArgumentsCacheMisses,
        returnMarkerCacheHits: counters.returnMarkerCacheHits,
        returnMarkerCacheMisses: counters.returnMarkerCacheMisses,
        separatorNormalizationCacheHits: counters.separatorNormalizationCacheHits,
        separatorNormalizationCacheMisses: counters.separatorNormalizationCacheMisses,
        articleRangeCacheHits: counters.articleRangeCacheHits,
        articleRangeCacheMisses: counters.articleRangeCacheMisses,
        parameterSeparatedArgumentsCacheHits: counters.parameterSeparatedArgumentsCacheHits,
        parameterSeparatedArgumentsCacheMisses: counters.parameterSeparatedArgumentsCacheMisses,
        routineExpressionParseCacheHits: counters.routineExpressionParseCacheHits,
        routineExpressionParseCacheMisses: counters.routineExpressionParseCacheMisses,
        candidatesReachingArgumentEvaluation: counters.candidatesReachingArgumentEvaluation,
        candidatesRejectedByArticleLiteral: counters.candidatesRejectedByArticleLiteral,
        expressionTypeResolutions: counters.expressionTypeResolutions,
        expressionOperandResolutions: counters.expressionOperandResolutions,
        expressionOperandCacheHits: counters.expressionOperandCacheHits,
        expressionOperandCacheMisses: counters.expressionOperandCacheMisses,
        argumentTypeCache: { ...counters.argumentTypeCache },
        slowestCalls: [...counters.slowestCalls],
        helpers: {
            processRoutineStatement: summarizeRoutineResolutionHelper(counters.helpers.processRoutineStatement),
            parseConditionalBlock: summarizeRoutineResolutionHelper(counters.helpers.parseConditionalBlock),
            resolveBooleanCondition: summarizeRoutineResolutionHelper(counters.helpers.resolveBooleanCondition),
            resolveRoutineCall: summarizeRoutineResolutionHelper(counters.helpers.resolveRoutineCall),
            hasArticleBeforeScalarLiteral: summarizeRoutineResolutionHelper(counters.helpers.hasArticleBeforeScalarLiteral),
            splitRoutineArguments: summarizeRoutineResolutionHelper(counters.helpers.splitRoutineArguments),
            splitRoutineArgumentsUsingParameterSeparators: summarizeRoutineResolutionHelper(counters.helpers.splitRoutineArgumentsUsingParameterSeparators),
            splitScalarRoutineArguments: summarizeRoutineResolutionHelper(counters.helpers.splitScalarRoutineArguments),
            getRoutineArgumentSeparatorMatch: summarizeRoutineResolutionHelper(counters.helpers.getRoutineArgumentSeparatorMatch),
            diagnoseUnresolvedRoutineCall: summarizeRoutineResolutionHelper(counters.helpers.diagnoseUnresolvedRoutineCall),
            resolveRoutineArgumentType: summarizeRoutineResolutionHelper(counters.helpers.resolveRoutineArgumentType),
            resolveRoutineExpressionType: summarizeRoutineResolutionHelper(counters.helpers.resolveRoutineExpressionType),
            parseRoutineExpression: summarizeRoutineResolutionHelper(counters.helpers.parseRoutineExpression),
            resolveStructureFieldAccess: summarizeRoutineResolutionHelper(counters.helpers.resolveStructureFieldAccess),
            findStructureAccessMarkers: summarizeRoutineResolutionHelper(counters.helpers.findStructureAccessMarkers),
            findNestedStructureFields: summarizeRoutineResolutionHelper(counters.helpers.findNestedStructureFields)
        }
    };
}
const indefiniteArticles = new Set([
    'a', 'an', 'some', 'another'
]);
const definiteArticles = new Set([
    'the'
]);
const nullLiteralWords = new Set([
    'nil'
]);
const conjunctions = new Set(['and', 'ou', 'nem']);
const localVariableNameMarkers = new Set([
    'called'
    // 'named', 
    // 'known as', 
    // 'referred to as', 
    // 'designated as', 
    // 'denominated as', 
    // 'labeled', 
    // 'tagged', 
    // 'titled'
]);
const routinePredicateWords = new Set([
    'are', 'aren\'t', 'be', 'begin', 'begins', 'can', 'can\'t', 'cannot', 'could', 'couldn\'t', 'do', 'does', 'doesn\'t', 'don\'t', 'ends', 'has', 'have', 'is', 'isn\'t', 'look', 'looks', 'may', 'mayn\'t', 'need', 'needs', 'should', 'shouldn\'t', 'start', 'starts', 'was', 'wasn\'t', 'will', 'won\'t', 'would', 'wouldn\'t', 'given', 'using'
]);
const routineWordReplacements = new Map([
    ['from', 'from'],
    ['given', 'from'],
    ['with', 'from'],
    ['using', 'from'],
    ['in', 'to'],
    ['into', 'to'],
    ['to', 'to'],
    ['is', 'is'],
    ['are', 'is'],
    ['backward', 'backward'],
    ['backwards', 'backward'],
    ['counterclockwise', 'backward'],
    ['counter-clockwise', 'backward'],
    ['anticlockwise', 'backward'],
    ['anti-clockwise', 'backward'],
    ['at', 'at'],
    ['on', 'at'],
    ['another', 'an other'],
    ['nothing', 'something'],
    ['isn\'t', 'is'],
    ['ain\'t', 'is'],
    ['are\'nt', 'is'],
    ['wasn\'t', 'is'],
    ['weren\'t', 'is'],
    ['can\'t', 'can'],
    ['cannot', 'can'],
    ['couldn\'t', 'can'],
    ['didn\'t', 'do'],
    ['doesn\'t', 'do'],
    ['don\'t', 'do'],
    ['hasn\'t', 'has'],
    ['haven\'t', 'has'],
    ['hadn\'t', 'has'],
    ['mustn\'t', 'must'],
    ['needn\'t', 'need'],
    ['shouldn\'t', 'should'],
    ['won\'t', 'will'],
    ['wouldn\'t', 'will'],
    ['daren\'t', 'dare'],
    ['mayn\'t', 'may'],
    ['mightn\'t', 'may'],
    ['oughtn\'t', 'ought'],
    ['shan\'t', 'shall']
]);
const routineContractions = new Map([
    ['isn\'t', 'is not'],
    ['ain\'t', 'is not'],
    ['are\'nt', 'is not'],
    ['wasn\'t', 'is not'],
    ['weren\'t', 'is not'],
    ['can\'t', 'can not'],
    ['cannot', 'can not'],
    ['couldn\'t', 'can not'],
    ['didn\'t', 'do not'],
    ['doesn\'t', 'do not'],
    ['don\'t', 'do not'],
    ['hasn\'t', 'has not'],
    ['haven\'t', 'has not'],
    ['hadn\'t', 'has not'],
    ['mustn\'t', 'must not'],
    ['needn\'t', 'need not'],
    ['shouldn\'t', 'should not'],
    ['won\'t', 'will not'],
    ['wouldn\'t', 'will not'],
    ['daren\'t', 'dare not'],
    ['mayn\'t', 'may not'],
    ['mightn\'t', 'may not'],
    ['oughtn\'t', 'ought not'],
    ['shan\'t', 'shall not'],
    ['another', 'an other']
]);
function isIndefiniteArticleOrDeContraction(word) {
    const normalizedWord = word.toLowerCase();
    if (indefiniteArticles.has(normalizedWord)) {
        return true;
    }
    const expansion = routineContractions.get(normalizedWord);
    return expansion?.startsWith('of ') === true &&
        indefiniteArticles.has(expansion.slice(3));
}
const routineNameWordPattern = /\p{L}+/gu;
const articles = new Set([
    ...definiteArticles, ...indefiniteArticles
]);
function getRoutineArgumentArticle(word) {
    const normalizedWord = word.toLowerCase();
    if (articles.has(normalizedWord)) {
        return normalizedWord;
    }
    const expansion = routineContractions.get(normalizedWord)?.split(' ');
    return expansion?.length === 2 && articles.has(expansion[1])
        ? expansion[1]
        : undefined;
}
const pluralArticles = new Set([
    'some', 'the'
    // 'these', 
    // 'those',  
]);
const builtInStatementStarts = new Set([
    //'put', // put is not a built-in statement.
    'say', 'exit', 'if',
    'loop', 'break', 'repeat'
    //, 'allocate', 'point', 'point', 'point' // those are not needed here
    // 'push', 'privatize' , 'call' , 'Intel',
]);
const reservedStatementKeywordDisplayNames = new Map([
    ['exit', 'exit'],
    ['privatize', 'privatize'],
    //['push', 'push'],
    ['call', 'call'],
    ['loop', 'loop'],
    ['break', 'break'],
    ['repeat', 'repeat'],
    //['allocate', 'allocate'],
    //['deallocate', 'deallocate'],
    ['point', 'point'],
]);
const routineNameDelimiters = new Set([
    'about', 'above', 'across', 'after', 'against', 'all', 'alone', 'along', 'among', 'any', 'anywhere', 'around', 'as', 'at', 'away', 'back', 'backward', 'backwards', 'before', 'beginning', 'behind', 'below', 'beneath', 'beside', 'between', 'beyond', 'bigger', 'by', 'close', 'deep', 'diagonally', 'down', 'downward', 'ending', 'everywhere', 'except', 'finishing', 'facing', 'for', 'forward', 'from', 'given', 'giving', 'high', 'in', 'inside', 'into', 'larger', 'leaning', 'leftward', 'leftways', 'like', 'limiting', 'long', 'near', 'of', 'off', 'on', 'only', 'onto', 'out', 'outside', 'over', 'past', 'pointing', 'returning', 'rightward', 'rightways', 'shorter', 'sideway', 'sideways', 'similar', 'smaller', 'somewhere', 'slantwise', 'slantway', 'slantways', 'starting', 'tall', 'taller', 'thru', 'through', 'throughout', 'to', 'toward', 'towards', 'under', 'underneath', 'until', 'unto', 'up', 'upward', 'upon', 'using', 'via', 'while', 'with', 'within', 'without', 'and', 'both', 'but', 'either', 'neither', 'nor', 'or', 'a', 'an', 'another', 'some', 'the', 'plus', 'minus', 'times', 'divided', 'then', 'are', 'aren\'t', 'be', 'begin', 'begins', 'can', 'can\'t', 'cannot', 'could', 'couldn\'t', 'do', 'does', 'doesn\'t', 'don\'t', 'ends', 'has', 'have', 'is', 'isn\'t', 'look', 'looks', 'may', 'mayn\'t', 'need', 'needs', 'should', 'shouldn\'t', 'start', 'starts', 'was', 'wasn\'t', 'will', 'won\'t', 'would', 'wouldn\'t ', 'wide', 'end', 'left', 'right', 'equal',
    ...definiteArticles, ...conjunctions,
    ...routineContractions.keys(), ...routineWordReplacements.keys()
]);
const reservedIdentifierWords = new Set([
    ...routineNameDelimiters,
    ...conjunctions,
    'called',
    'to',
    //'if', 
    'decide'
]);
const normalizedTypeNameCache = new Map();
const normalizedTypeNameCacheLimit = 4096;
const normalizedRoutineNameCache = new Map();
const normalizedRoutineNameCacheLimit = 8192;
function normalizeTypeName(name) {
    const cached = normalizedTypeNameCache.get(name);
    if (cached !== undefined) {
        return cached;
    }
    const normalized = name.trim().replace(/\s+/gu, ' ').toLowerCase();
    if (name.length <= 256) {
        if (normalizedTypeNameCache.size >= normalizedTypeNameCacheLimit) {
            normalizedTypeNameCache.clear();
        }
        normalizedTypeNameCache.set(name, normalized);
    }
    return normalized;
}
function normalizeRoutineName(name) {
    const profileCounters = activeRoutineResolutionProfileCounters;
    if (profileCounters) {
        profileCounters.nameNormalizationCalls++;
    }
    const cached = normalizedRoutineNameCache.get(name);
    if (cached !== undefined) {
        if (profileCounters) {
            profileCounters.nameNormalizationCacheHits++;
        }
        return cached;
    }
    if (profileCounters) {
        profileCounters.nameNormalizationCacheMisses++;
    }
    let normalized = '';
    let segmentStart = 0;
    let depth = 0;
    for (let index = 0; index < name.length; index++) {
        if (name[index] === '(') {
            if (depth === 0) {
                normalized += normalizeRoutineNameWords(name.slice(segmentStart, index));
                segmentStart = index;
            }
            depth++;
        }
        else if (name[index] === ')' && depth > 0) {
            depth--;
            if (depth === 0) {
                normalized += `(${normalizeTypeName(name.slice(segmentStart + 1, index))})`;
                segmentStart = index + 1;
            }
        }
    }
    normalized += depth === 0
        ? normalizeRoutineNameWords(name.slice(segmentStart))
        : normalizeRoutineNameWords(name.slice(segmentStart));
    normalized = normalized.trim().replace(/\s+/gu, ' ');
    if (name.length <= 256) {
        if (normalizedRoutineNameCache.size >= normalizedRoutineNameCacheLimit) {
            const oldest = normalizedRoutineNameCache.keys().next().value;
            if (oldest !== undefined) {
                normalizedRoutineNameCache.delete(oldest);
            }
        }
        normalizedRoutineNameCache.set(name, normalized);
    }
    return normalized;
}
function normalizeRoutineNameWords(name) {
    const words = normalizeTypeName(name).split(' ').filter(Boolean);
    const expandedWords = words.flatMap(word => (routineContractions.get(word) ?? word).split(' '));
    for (let index = 0; index < expandedWords.length; index++) {
        const word = expandedWords[index];
        if (word === 'to' && articles.has(expandedWords[index + 1] ?? '')) {
            expandedWords[index] = 'to';
        }
        else {
            expandedWords[index] = routineWordReplacements.get(word) ?? word;
        }
    }
    for (let index = 1; index < expandedWords.length; index++) {
        if (expandedWords[index - 1] === 'equal' && expandedWords[index] === 'to') {
            expandedWords[index] = 'to';
        }
    }
    return expandedWords.join(' ');
}
function appendNormalizedRoutineWord(normalizedWords, sourceWord) {
    const normalizedWord = normalizeTypeName(sourceWord);
    const expandedWords = (routineContractions.get(normalizedWord) ?? normalizedWord).split(' ');
    for (const expandedWord of expandedWords) {
        const previousIndex = normalizedWords.length - 1;
        if (previousIndex >= 0 &&
            normalizedWords[previousIndex] === 'to' &&
            articles.has(expandedWord)) {
            normalizedWords[previousIndex] = 'to';
            if (previousIndex > 0 &&
                normalizedWords[previousIndex - 1] === 'equal') {
                normalizedWords[previousIndex] = 'to';
            }
        }
        let word = routineWordReplacements.get(expandedWord) ?? expandedWord;
        if (previousIndex >= 0 &&
            normalizedWords[previousIndex] === 'equal' &&
            word === 'to') {
            word = 'to';
        }
        normalizedWords.push(word);
    }
}
function routineNameKey(name) {
    return `${normalizeRoutineName(name.name)}${name.qualifier ?? ''}`;
}
function pluralizeTypeName(name) {
    const trimmedName = name.trim();
    if (!trimmedName) {
        return name;
    }
    const words = trimmedName.split(/\s+/u);
    const lastWordIndex = words.length - 1;
    words[lastWordIndex] = (0, plural_1.default)(words[lastWordIndex]);
    return words.join(' ');
}
function parseTypeDeclarationSyntax(source, options = {}, profile = false, onProgress = options.onProgress) {
    const diagnostics = [];
    const reportProgress = Boolean(onProgress);
    const measure = profile || reportProgress;
    const memoryBefore = measure ? process.memoryUsage() : undefined;
    const lexicalStartedAt = measure ? node_perf_hooks_1.performance.now() : 0;
    onProgress?.('the lexical analysis and comment masking', 'start');
    const commentRanges = [];
    const maskedSource = maskComments(source, diagnostics, commentRanges);
    const parserSource = maskedSource.source;
    const lexicalFinishedAt = measure ? node_perf_hooks_1.performance.now() : 0;
    onProgress?.('the lexical analysis and comment masking', 'finish', lexicalFinishedAt - lexicalStartedAt);
    onProgress?.('the syntactic analysis', 'start');
    const syntaxStartedAt = lexicalFinishedAt;
    const declarations = [];
    const globalVariables = [];
    const routines = parseRoutineDeclarations(parserSource, diagnostics);
    const reusableDeclarations = createReusableDeclarationIndex(options.reusableDeclarationRegions);
    let reusedDeclarationCount = 0;
    let segmentStart = 0;
    let periodIndex = findDeclarationPeriod(parserSource, segmentStart);
    while (periodIndex !== -1) {
        const declarationStart = findDeclarationStart(parserSource, segmentStart, periodIndex);
        const article = declarationStart === undefined
            ? undefined
            : readWord(parserSource, declarationStart, periodIndex);
        if (article && definiteArticles.has(article.value.toLowerCase())) {
            const currentRange = {
                start: declarationStart,
                end: periodIndex + 1
            };
            const reusable = takeReusableDeclaration(reusableDeclarations.globalVariables, 'global-variable', source, currentRange);
            const variable = reusable
                ? rebaseParsedRegion(reusable.declaration, currentRange.start - reusable.region.range.start)
                : parseGlobalVariableDeclaration(parserSource, declarationStart, periodIndex, diagnostics);
            if (variable) {
                globalVariables.push(variable);
                reusedDeclarationCount += Number(Boolean(reusable));
            }
        }
        else if (article) {
            const currentRange = {
                start: declarationStart,
                end: periodIndex + 1
            };
            const reusable = takeReusableDeclaration(reusableDeclarations.types, 'type', source, currentRange);
            const declaration = reusable
                ? rebaseParsedRegion(reusable.declaration, currentRange.start - reusable.region.range.start)
                : parseDeclaration(parserSource, declarationStart, periodIndex, diagnostics);
            if (declaration) {
                declarations.push(declaration);
                reusedDeclarationCount += Number(Boolean(reusable));
            }
        }
        segmentStart = periodIndex + 1;
        periodIndex = findDeclarationPeriod(parserSource, segmentStart);
    }
    setRoutineBodyRanges(parserSource, routines, [...declarations, ...globalVariables].map(declaration => declaration.range));
    const syntaxFinishedAt = measure ? node_perf_hooks_1.performance.now() : 0;
    onProgress?.('the syntactic analysis', 'finish', syntaxFinishedAt - syntaxStartedAt);
    const syntaxDiagnostics = diagnostics.map(diagnostic => ({
        ...diagnostic,
        range: { ...diagnostic.range }
    }));
    const regions = createParserRegions(source, parserSource, declarations, globalVariables, routines, syntaxDiagnostics, maskedSource.complete, syntaxDiagnostics);
    return {
        source,
        parserSource,
        declarations,
        globalVariables,
        routines,
        commentRanges,
        diagnostics,
        regions,
        lexicallyComplete: maskedSource.complete,
        syntaxDiagnostics,
        metrics: {
            lexicalStartedAt,
            lexicalFinishedAt,
            syntaxStartedAt,
            syntaxFinishedAt,
            reusedDeclarationCount,
            heapUsedBeforeBytes: memoryBefore?.heapUsed ?? 0,
            rssBeforeBytes: memoryBefore?.rss ?? 0
        }
    };
}
function parseTypeDeclarationRegion(source, region, onProfile) {
    const startedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
    if (!region.syntacticallyComplete) {
        throw new Error('Cannot parse a syntactically incomplete declaration region.');
    }
    if (region.range.start < 0 ||
        region.range.end > source.length ||
        region.range.start >= region.range.end) {
        throw new Error('Declaration region range is outside the source document.');
    }
    const regionSource = source.slice(region.range.start, region.range.end);
    if (fingerprintRegion(region.kind, region.name, regionSource) !==
        region.fingerprint) {
        throw new Error('Declaration region fingerprint does not match the source.');
    }
    const syntax = parseTypeDeclarationSyntax(regionSource, {}, Boolean(onProfile));
    if (syntax.diagnostics.length > 0) {
        throw new Error('Declaration region produced syntax diagnostics.');
    }
    if (syntax.regions.length !== 1 ||
        !syntax.regions[0].syntacticallyComplete) {
        throw new Error('Declaration region did not produce one complete syntax region.');
    }
    const reportProfile = () => {
        onProfile?.({
            kind: region.kind,
            sourceCodeUnits: regionSource.length,
            lexicalMs: syntax.metrics.lexicalFinishedAt -
                syntax.metrics.lexicalStartedAt,
            syntaxMs: syntax.metrics.syntaxFinishedAt -
                syntax.metrics.syntaxStartedAt,
            totalMs: node_perf_hooks_1.performance.now() - startedAt
        });
    };
    if (region.kind === 'type') {
        if (syntax.declarations.length !== 1) {
            throw new Error('Declaration region did not parse as exactly one type.');
        }
        const declaration = rebaseParsedRegion(syntax.declarations[0], region.range.start);
        if (declaration.name.normalizedName !== region.name) {
            throw new Error('Parsed type name does not match its declaration region.');
        }
        reportProfile();
        return { kind: 'type', region, declaration };
    }
    if (region.kind === 'global-variable') {
        if (syntax.globalVariables.length !== 1) {
            throw new Error('Declaration region did not parse as exactly one global variable.');
        }
        const declaration = rebaseParsedRegion(syntax.globalVariables[0], region.range.start);
        if (declaration.name.normalizedName !== region.name) {
            throw new Error('Parsed variable name does not match its declaration region.');
        }
        reportProfile();
        return { kind: 'global-variable', region, declaration };
    }
    if (syntax.routines.length !== 1) {
        throw new Error('Declaration region did not parse as exactly one routine.');
    }
    const declaration = rebaseParsedRegion(syntax.routines[0], region.range.start, { from: 0, to: region.range.start });
    if (declaration.name.normalizedName !== region.name) {
        throw new Error('Parsed routine name does not match its declaration region.');
    }
    reportProfile();
    return { kind: 'routine', region, declaration };
}
function resolveRoutineSyntaxRegions(source, syntax, regions, workspaceSymbols, onProfile) {
    const startedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
    if (syntax.source !== source) {
        throw new Error('Syntax snapshot does not match the source document.');
    }
    const syntaxRoutinesByRegion = new Map(syntax.regions
        .filter(region => region.kind === 'routine')
        .map(region => [
        `${region.range.start}:${region.range.end}:${region.fingerprint}`,
        region
    ]));
    const requestedRoutines = regions.map(region => {
        if (region.kind !== 'routine' || !region.syntacticallyComplete) {
            throw new Error('Routine resolution worklists require syntactically complete routine regions.');
        }
        const key = `${region.range.start}:${region.range.end}:${region.fingerprint}`;
        if (!syntaxRoutinesByRegion.has(key)) {
            throw new Error('Routine region does not belong to the syntax snapshot.');
        }
        const parsedRegion = parseTypeDeclarationRegion(source, region);
        if (parsedRegion.kind !== 'routine') {
            throw new Error('Routine region parser returned a non-routine declaration.');
        }
        return parsedRegion.declaration;
    });
    const localDeclarations = syntax.declarations.map(declaration => rebaseParsedRegion(declaration, 0));
    const localGlobalVariables = syntax.globalVariables.map(declaration => rebaseParsedRegion(declaration, 0));
    const workspaceDeclarations = (workspaceSymbols?.declarations ?? []).map(declaration => rebaseParsedRegion(declaration, 0));
    const workspaceGlobalVariables = (workspaceSymbols?.globalVariables ?? []).map(declaration => rebaseParsedRegion(declaration, 0));
    const workspaceRoutines = (workspaceSymbols?.routines ?? []).map(routine => rebaseParsedRegion(routine, 0));
    const symbols = new TypeSymbolTable([
        ...localDeclarations,
        ...workspaceDeclarations
    ]);
    resolveFields(syntax.parserSource, [...localDeclarations, ...localGlobalVariables], symbols, []);
    const globalVariables = [
        ...localGlobalVariables,
        ...workspaceGlobalVariables
    ];
    const requestedByRegion = new Map(regions.map((region, index) => [
        `${region.range.start}:${region.range.end}:${region.fingerprint}`,
        requestedRoutines[index]
    ]));
    const routineRegionsByRange = new Map(syntax.regions
        .filter(region => region.kind === 'routine')
        .map(region => [
        `${region.range.start}:${region.range.end}`,
        region
    ]));
    const localRoutineCandidates = syntax.routines.map(routine => {
        const region = routineRegionsByRange.get(`${routine.range.start}:${routine.bodyRange.end}`);
        const requested = region
            ? requestedByRegion.get(`${region.range.start}:${region.range.end}:${region.fingerprint}`)
            : undefined;
        return requested ?? rebaseParsedRegion(routine, 0);
    });
    const workspaceRoutineCandidates = workspaceRoutines.map(routine => resolveRoutineCandidateTypes(routine, symbols));
    const routineCandidates = [
        ...localRoutineCandidates,
        ...workspaceRoutineCandidates
    ];
    const symbolSetupMs = onProfile ? node_perf_hooks_1.performance.now() - startedAt : 0;
    const profileCounters = onProfile
        ? createRoutineResolutionProfileCounters()
        : undefined;
    const previousCounters = activeRoutineResolutionProfileCounters;
    activeRoutineResolutionProfileCounters = profileCounters;
    const diagnostics = [];
    let routineParameterResolutionMs = 0;
    let computedFieldResolutionMs = 0;
    let routineCallResolutionMs = 0;
    let routineVariableValidationMs = 0;
    try {
        let phaseStartedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
        const candidateDiagnostics = [];
        resolveRoutineParameters(source, localRoutineCandidates, symbols, candidateDiagnostics);
        diagnostics.push(...candidateDiagnostics.filter(diagnostic => regions.some(region => diagnostic.range.start >= region.range.start &&
            diagnostic.range.end <= region.range.end)));
        routineParameterResolutionMs = onProfile
            ? node_perf_hooks_1.performance.now() - phaseStartedAt
            : 0;
        phaseStartedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
        candidateDiagnostics.length = 0;
        resolveComputedFields(localRoutineCandidates, symbols, new GlobalVariableSymbolTable(globalVariables), candidateDiagnostics);
        resolveComputedFields(workspaceRoutineCandidates, symbols, new GlobalVariableSymbolTable(globalVariables), []);
        diagnostics.push(...candidateDiagnostics.filter(diagnostic => regions.some(region => diagnostic.range.start >= region.range.start &&
            diagnostic.range.end <= region.range.end)));
        computedFieldResolutionMs = onProfile
            ? node_perf_hooks_1.performance.now() - phaseStartedAt
            : 0;
        phaseStartedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
        resolveRoutineCalls(syntax.parserSource, requestedRoutines, globalVariables, symbols, diagnostics, routineCandidates, true);
        routineCallResolutionMs = onProfile
            ? node_perf_hooks_1.performance.now() - phaseStartedAt
            : 0;
        phaseStartedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
        validateRoutineVariableNames(requestedRoutines, diagnostics);
        routineVariableValidationMs = onProfile
            ? node_perf_hooks_1.performance.now() - phaseStartedAt
            : 0;
    }
    finally {
        activeRoutineResolutionProfileCounters = previousCounters;
    }
    if (onProfile) {
        onProfile({
            routineCount: requestedRoutines.length,
            declarationCount: localDeclarations.length,
            globalVariableCount: globalVariables.length,
            routineCandidates: routineCandidates.length,
            statementsVisited: profileCounters?.statementsVisited ?? 0,
            symbolSetupMs,
            routineParameterResolutionMs,
            computedFieldResolutionMs,
            routineCallResolutionMs,
            routineVariableValidationMs,
            totalMs: node_perf_hooks_1.performance.now() - startedAt
        });
    }
    return { routines: requestedRoutines, diagnostics };
}
function parseTypeDeclarations(source, workspaceSymbols, onProfile, options = {}) {
    const totalStartedAt = options.onProgress ? node_perf_hooks_1.performance.now() : 0;
    options.onProgress?.('the total analysis of the document', 'start');
    const syntax = parseTypeDeclarationSyntax(source, options, Boolean(onProfile || options.onProgress));
    const parsed = resolveTypeDeclarationSyntaxCore(source, syntax, workspaceSymbols, onProfile, options, false);
    if (options.onProgress) {
        options.onProgress('the total analysis of the document', 'finish', node_perf_hooks_1.performance.now() - totalStartedAt);
    }
    return parsed;
}
function resolveTypeDeclarationSyntax(source, syntax, workspaceSymbols, onProfile, options = {}) {
    const totalStartedAt = options.onProgress ? node_perf_hooks_1.performance.now() : 0;
    options.onProgress?.('the total analysis of the document', 'start');
    const parsed = resolveTypeDeclarationSyntaxCore(source, syntax, workspaceSymbols, onProfile, options, true);
    if (options.onProgress) {
        options.onProgress('the total analysis of the document', 'finish', node_perf_hooks_1.performance.now() - totalStartedAt);
    }
    return parsed;
}
function resolveTypeDeclarationSyntaxCore(source, syntax, workspaceSymbols, onProfile, options, preserveSyntax) {
    if (syntax.source !== source) {
        throw new Error('Syntax snapshot does not match the source document.');
    }
    const hasSyntaxProfile = syntax.metrics.heapUsedBeforeBytes > 0;
    const startedAt = onProfile
        ? hasSyntaxProfile
            ? syntax.metrics.lexicalStartedAt
            : node_perf_hooks_1.performance.now()
        : 0;
    const memoryBefore = onProfile
        ? hasSyntaxProfile
            ? {
                heapUsed: syntax.metrics.heapUsedBeforeBytes,
                rss: syntax.metrics.rssBeforeBytes
            }
            : process.memoryUsage()
        : undefined;
    const routineProfileCounters = onProfile
        ? createRoutineResolutionProfileCounters()
        : undefined;
    activeRoutineResolutionProfileCounters = routineProfileCounters;
    const { parserSource, commentRanges, lexicallyComplete, metrics: { lexicalStartedAt, lexicalFinishedAt, syntaxStartedAt, syntaxFinishedAt, reusedDeclarationCount } } = syntax;
    let declarations = preserveSyntax
        ? syntax.declarations.map(declaration => rebaseParsedRegion(declaration, 0))
        : syntax.declarations;
    let globalVariables = preserveSyntax
        ? syntax.globalVariables.map(declaration => rebaseParsedRegion(declaration, 0))
        : syntax.globalVariables;
    const routines = preserveSyntax
        ? syntax.routines.map(routine => rebaseParsedRegion(routine, 0))
        : syntax.routines;
    const diagnostics = preserveSyntax
        ? syntax.diagnostics.map(diagnostic => ({
            ...diagnostic,
            range: { ...diagnostic.range }
        }))
        : syntax.diagnostics;
    const regionKeysByRange = getParserRegionKeysByRange(syntax.regions);
    const reusedSemanticRegionKeys = new Set();
    if (options.reusableSemanticRegions) {
        const reused = reuseSemanticDeclarationRegions(source, syntax.regions, declarations, globalVariables, options.reusableSemanticRegions);
        declarations = reused.declarations;
        globalVariables = reused.globalVariables;
        for (const key of reused.regionKeys) {
            reusedSemanticRegionKeys.add(key);
        }
    }
    const declarationsToResolve = declarations.filter(declaration => !reusedSemanticRegionKeys.has(regionKeysByRange.get(parserRegionRangeKey('type', declaration.range)) ?? ''));
    const globalVariablesToResolve = globalVariables.filter(declaration => !reusedSemanticRegionKeys.has(regionKeysByRange.get(parserRegionRangeKey('global-variable', declaration.range)) ?? ''));
    for (const declaration of declarationsToResolve) {
        resetTypeAliasFields(parserSource, declaration.fields);
    }
    for (const declaration of globalVariablesToResolve) {
        resetTypeAliasFields(parserSource, declaration.fields);
    }
    let dependencyResolutionMs = 0;
    let dependencyResolutionStartedAt = 0;
    let dependencyResolutionFinishedAt = 0;
    const catalogStartedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : syntaxFinishedAt;
    options.onProgress?.('the construction of the symbol catalog', 'start');
    const symbols = new TypeSymbolTable([
        ...declarations,
        ...(workspaceSymbols?.declarations ?? [])
    ], onProfile
        ? (durationMs, startTimeMs, endTimeMs) => {
            dependencyResolutionMs += durationMs;
            dependencyResolutionStartedAt = startTimeMs;
            dependencyResolutionFinishedAt = endTimeMs;
        }
        : undefined, options.onProgress
        ? (state, durationMs) => options.onProgress?.('the resolution of dependencies between types', state, durationMs)
        : undefined);
    normalizeGlobalVariableScalarTypes(globalVariablesToResolve, symbols);
    const globalVariableSymbols = new GlobalVariableSymbolTable([
        ...globalVariables,
        ...(workspaceSymbols?.globalVariables ?? [])
    ]);
    const reusedRoutines = reuseRoutineRegions(source, routines, options.reusableRoutineRegions);
    const routinesToResolve = routines.filter(routine => !reusedRoutines.has(routine));
    const routineSymbols = new RoutineSymbolTable(routines);
    const workspaceRoutineCandidates = options.resolveRoutineCalls === false
        ? []
        : (workspaceSymbols?.routines ?? []).map(routine => resolveRoutineCandidateTypes(routine, symbols));
    const routineCandidates = [...routines, ...workspaceRoutineCandidates];
    const catalogFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the construction of the symbol catalog', 'finish', catalogFinishedAt - catalogStartedAt);
    const catalogBuildMs = catalogFinishedAt - catalogStartedAt;
    options.onProgress?.('the resolution of simple and composite types', 'start');
    const typeResolutionStartedAt = catalogFinishedAt;
    validateBaseTypes(declarationsToResolve, symbols, diagnostics);
    resolveFields(parserSource, [...declarationsToResolve, ...globalVariablesToResolve], symbols, diagnostics);
    validateUnionTargets([...declarations, ...globalVariables], diagnostics);
    const typeResolutionFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the resolution of simple and composite types', 'finish', typeResolutionFinishedAt - typeResolutionStartedAt);
    options.onProgress?.('the resolution of global variables', 'start');
    const globalVariableResolutionStartedAt = typeResolutionFinishedAt;
    validateGlobalVariableTypes(globalVariablesToResolve, symbols, diagnostics);
    validateGlobalVariableInitializers(globalVariablesToResolve, symbols, diagnostics);
    const globalVariableResolutionFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the resolution of global variables', 'finish', globalVariableResolutionFinishedAt - globalVariableResolutionStartedAt);
    options.onProgress?.('the validation of declarations', 'start');
    validateReservedNames(parserSource, declarations, globalVariables, diagnostics);
    validateIdentifierPunctuation(parserSource, [...declarations, ...globalVariables].map(declaration => declaration.name), diagnostics);
    const routineResolutionStartedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the validation of declarations', 'finish', routineResolutionStartedAt - globalVariableResolutionFinishedAt);
    options.onProgress?.('the resolution of routine parameters', 'start');
    const routineParameterResolutionStartedAt = routineResolutionStartedAt;
    if (options.resolveRoutineParameterTypes !== false) {
        resolveRoutineParameters(parserSource, routinesToResolve, symbols, diagnostics);
    }
    const routineParameterResolutionFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    const routineParameterResolutionMs = onProfile
        ? routineParameterResolutionFinishedAt - routineParameterResolutionStartedAt
        : 0;
    options.onProgress?.('the resolution of routine parameters', 'finish', routineParameterResolutionFinishedAt - routineParameterResolutionStartedAt);
    const computedFieldResolutionStartedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the resolution of calculated fields', 'start');
    resolveComputedFields(routinesToResolve, symbols, globalVariableSymbols, diagnostics);
    resolveComputedFields(workspaceRoutineCandidates, symbols, globalVariableSymbols, []);
    const computedFieldResolutionFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    const computedFieldResolutionMs = onProfile
        ? computedFieldResolutionFinishedAt - computedFieldResolutionStartedAt
        : 0;
    options.onProgress?.('the resolution of calculated fields', 'finish', computedFieldResolutionFinishedAt - computedFieldResolutionStartedAt);
    const routineCallResolutionStartedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the resolution of routine calls', 'start');
    if (options.resolveRoutineCalls !== false) {
        resolveRoutineCalls(parserSource, routinesToResolve, globalVariableSymbols.entries.map(symbol => symbol.declaration), symbols, diagnostics, routineCandidates, options.cacheRoutineArgumentTypes !== false, options.preferMostSpecificRoutineCandidates !== false);
    }
    else {
        for (const routine of routinesToResolve) {
            const body = parserSource.slice(routine.bodyRange.start, routine.bodyRange.end);
            if (body.trim().length > 0) {
                continue;
            }
            diagnostics.push({
                message: `Routine "${routine.name.name}" has no statements.`,
                range: { start: routine.bodyRange.start, end: routine.bodyRange.start },
                severity: 'hint'
            });
            if (routine.isBooleanFunction) {
                diagnostics.push({
                    message: 'Boolean functions should contain a valid "Say yes" or "Say no" statement.',
                    range: routine.name.range
                });
            }
        }
    }
    const routineCallResolutionFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    const routineCallResolutionMs = onProfile
        ? routineCallResolutionFinishedAt - routineCallResolutionStartedAt
        : 0;
    options.onProgress?.('the resolution of routine calls', 'finish', routineCallResolutionFinishedAt - routineCallResolutionStartedAt);
    const routineVariableValidationStartedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    options.onProgress?.('the validation of routine variables', 'start');
    validateRoutineVariableNames(routinesToResolve, diagnostics);
    const routineVariableValidationFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    const routineVariableValidationMs = onProfile
        ? routineVariableValidationFinishedAt - routineVariableValidationStartedAt
        : 0;
    options.onProgress?.('the validation of routine variables', 'finish', routineVariableValidationFinishedAt - routineVariableValidationStartedAt);
    const routineResolutionFinishedAt = onProfile || options.onProgress
        ? node_perf_hooks_1.performance.now()
        : 0;
    const parsedDocument = {
        parserSource,
        declarations,
        globalVariables,
        routines,
        regions: createParserRegions(source, parserSource, declarations, globalVariables, routines, diagnostics, lexicallyComplete, syntax.syntaxDiagnostics),
        commentRanges,
        symbols,
        globalVariableSymbols,
        routineSymbols,
        diagnostics
    };
    let routineVerificationStatus = 'not-requested';
    let incrementalVerificationStatus = 'not-requested';
    let routineVerificationStartedAt = 0;
    let routineVerificationMs = 0;
    let verificationFallback;
    if (options.verifyIncrementalRoutineResolution &&
        (reusedRoutines.size > 0 || reusedSemanticRegionKeys.size > 0)) {
        routineVerificationStartedAt = node_perf_hooks_1.performance.now();
        options.onProgress?.('the incremental differential verification', 'start');
        const completeParse = parseTypeDeclarations(source, workspaceSymbols, undefined, {
            ...options,
            incrementalRoutineResolution: false,
            verifyIncrementalRoutineResolution: false,
            onIncrementalVerification: undefined,
            onProgress: undefined,
            reusableSemanticRegions: undefined,
            reusableRoutineRegions: undefined
        });
        const snapshotValue = (value, includeRoutine = false, ancestors = new Set()) => {
            if (value === null || typeof value !== 'object') {
                return value;
            }
            const object = value;
            if (!includeRoutine &&
                'bodyRange' in object &&
                Array.isArray(object.calls) &&
                object.name !== null &&
                typeof object.name === 'object') {
                const routine = value;
                return {
                    routineTarget: routine.bindingId,
                    name: routine.name.normalizedName,
                    range: routine.range,
                    bodyRange: routine.bodyRange
                };
            }
            if (ancestors.has(value)) {
                throw new Error('Incremental verification encountered a non-routine cycle.');
            }
            ancestors.add(value);
            const snapshot = Array.isArray(value)
                ? value.map(item => snapshotValue(item, false, ancestors))
                : Object.fromEntries(Object.entries(object).map(([key, child]) => [
                    key,
                    snapshotValue(child, false, ancestors)
                ]));
            ancestors.delete(value);
            return snapshot;
        };
        const getSnapshot = (parsed) => ({
            declarations: parsed.declarations,
            globalVariables: parsed.globalVariables,
            routines: parsed.routines.map(routine => snapshotValue(routine, true)),
            references: getParsedReferences(parsed),
            diagnostics: parsed.diagnostics
        });
        const matched = (0, node_util_1.isDeepStrictEqual)(getSnapshot(parsedDocument), getSnapshot(completeParse));
        incrementalVerificationStatus = matched ? 'matched' : 'fallback';
        if (reusedRoutines.size > 0) {
            routineVerificationStatus = incrementalVerificationStatus;
        }
        routineVerificationMs = node_perf_hooks_1.performance.now() - routineVerificationStartedAt;
        options.onIncrementalVerification?.(matched);
        if (!matched) {
            verificationFallback = completeParse;
        }
    }
    if (routineVerificationMs > 0) {
        options.onProgress?.('the incremental differential verification', 'finish', routineVerificationMs);
    }
    if (onProfile) {
        const tokenCountingStartedAt = node_perf_hooks_1.performance.now();
        options.onProgress?.('the approximate token counting', 'start');
        const tokenPattern = /[\p{L}\p{N}_]+|[^\s]/gu;
        let tokenCount = 0;
        while (tokenPattern.exec(parserSource)) {
            tokenCount++;
        }
        const finishedAt = node_perf_hooks_1.performance.now();
        options.onProgress?.('the approximate token counting', 'finish', finishedAt - tokenCountingStartedAt);
        const memoryAfter = process.memoryUsage();
        onProfile({
            phases: [
                {
                    name: 'comment-masking',
                    startTimeMs: lexicalStartedAt,
                    endTimeMs: lexicalFinishedAt,
                    durationMs: lexicalFinishedAt - lexicalStartedAt
                },
                {
                    name: 'syntax-parsing',
                    startTimeMs: syntaxStartedAt,
                    endTimeMs: syntaxFinishedAt,
                    durationMs: syntaxFinishedAt - syntaxStartedAt
                },
                {
                    name: 'symbol-catalog',
                    startTimeMs: catalogStartedAt,
                    endTimeMs: catalogFinishedAt,
                    durationMs: catalogFinishedAt - catalogStartedAt
                },
                ...(dependencyResolutionFinishedAt > dependencyResolutionStartedAt
                    ? [{
                            name: 'type-dependency-resolution',
                            startTimeMs: dependencyResolutionStartedAt,
                            endTimeMs: dependencyResolutionFinishedAt,
                            durationMs: dependencyResolutionMs
                        }]
                    : []),
                {
                    name: 'type-resolution',
                    startTimeMs: typeResolutionStartedAt,
                    endTimeMs: typeResolutionFinishedAt,
                    durationMs: typeResolutionFinishedAt - typeResolutionStartedAt
                },
                {
                    name: 'global-variable-resolution',
                    startTimeMs: globalVariableResolutionStartedAt,
                    endTimeMs: globalVariableResolutionFinishedAt,
                    durationMs: globalVariableResolutionFinishedAt -
                        globalVariableResolutionStartedAt
                },
                {
                    name: 'declaration-validation',
                    startTimeMs: globalVariableResolutionFinishedAt,
                    endTimeMs: routineResolutionStartedAt,
                    durationMs: routineResolutionStartedAt -
                        globalVariableResolutionFinishedAt
                },
                {
                    name: 'routine-parameter-resolution',
                    startTimeMs: routineParameterResolutionStartedAt,
                    endTimeMs: routineParameterResolutionFinishedAt,
                    durationMs: routineParameterResolutionMs
                },
                {
                    name: 'computed-field-resolution',
                    startTimeMs: computedFieldResolutionStartedAt,
                    endTimeMs: computedFieldResolutionFinishedAt,
                    durationMs: computedFieldResolutionMs
                },
                {
                    name: 'routine-call-resolution',
                    startTimeMs: routineCallResolutionStartedAt,
                    endTimeMs: routineCallResolutionFinishedAt,
                    durationMs: routineCallResolutionMs
                },
                {
                    name: 'routine-variable-validation',
                    startTimeMs: routineVariableValidationStartedAt,
                    endTimeMs: routineVariableValidationFinishedAt,
                    durationMs: routineVariableValidationMs
                },
                {
                    name: 'routine-resolution',
                    startTimeMs: routineResolutionStartedAt,
                    endTimeMs: routineResolutionFinishedAt,
                    durationMs: routineResolutionFinishedAt - routineResolutionStartedAt
                },
                ...(routineVerificationMs > 0
                    ? [{
                            name: 'incremental-verification',
                            startTimeMs: routineVerificationStartedAt,
                            endTimeMs: routineVerificationStartedAt + routineVerificationMs,
                            durationMs: routineVerificationMs
                        }]
                    : []),
                {
                    name: 'profile-token-count',
                    startTimeMs: tokenCountingStartedAt,
                    endTimeMs: finishedAt,
                    durationMs: finishedAt - tokenCountingStartedAt
                },
                {
                    name: 'parse-total',
                    startTimeMs: startedAt,
                    endTimeMs: finishedAt,
                    durationMs: finishedAt - startedAt
                }
            ],
            heapUsedBeforeBytes: memoryBefore?.heapUsed ?? 0,
            heapUsedAfterBytes: memoryAfter.heapUsed,
            rssBeforeBytes: memoryBefore?.rss ?? 0,
            rssAfterBytes: memoryAfter.rss,
            lexicalMs: lexicalFinishedAt - lexicalStartedAt,
            syntaxMs: syntaxFinishedAt - syntaxStartedAt,
            symbolCatalogMs: Math.max(0, catalogBuildMs - dependencyResolutionMs),
            dependencyResolutionMs,
            typeResolutionMs: typeResolutionFinishedAt - typeResolutionStartedAt,
            globalVariableResolutionMs: globalVariableResolutionFinishedAt - globalVariableResolutionStartedAt,
            routineResolutionMs: routineResolutionFinishedAt - routineResolutionStartedAt,
            routineParameterResolutionMs,
            computedFieldResolutionMs,
            routineCallResolutionMs,
            routineVariableValidationMs,
            routineStatementsVisited: routineProfileCounters?.statementsVisited ?? 0,
            routineNameMatchSearches: routineProfileCounters?.nameMatchSearches ?? 0,
            routineNameSpanChecks: routineProfileCounters?.nameSpanChecks ?? 0,
            routineNameCandidateChecks: routineProfileCounters?.nameCandidateChecks ?? 0,
            routineNameCandidatesSkippedByQualifier: routineProfileCounters?.nameCandidatesSkippedByQualifier ?? 0,
            routineNameNormalizationCalls: routineProfileCounters?.nameNormalizationCalls ?? 0,
            routineNameNormalizationCacheHits: routineProfileCounters?.nameNormalizationCacheHits ?? 0,
            routineNameNormalizationCacheMisses: routineProfileCounters?.nameNormalizationCacheMisses ?? 0,
            routineResolutionProfile: routineProfileCounters
                ? summarizeRoutineResolutionProfile(routineProfileCounters)
                : undefined,
            totalMs: finishedAt - startedAt,
            sourceCodeUnits: source.length,
            tokenCount,
            declarations: declarations.length,
            globalVariables: globalVariables.length,
            routines: routines.length,
            reusedDeclarationCount,
            reusedRoutineCount: reusedRoutines.size,
            symbols: symbols.entries.length +
                globalVariableSymbols.entries.length +
                routineSymbols.entries.length,
            reusedSemanticRegionCount: reusedSemanticRegionKeys.size,
            routineResolutionStrategy: reusedRoutines.size > 0
                ? 'worklist'
                : 'complete',
            declarationResolutionStrategy: reusedSemanticRegionKeys.size > 0 ? 'worklist' : 'complete',
            routineVerificationStatus,
            routineVerificationMs: reusedRoutines.size > 0
                ? routineVerificationMs
                : 0,
            incrementalVerificationStatus,
            incrementalVerificationMs: routineVerificationMs
        });
    }
    activeRoutineResolutionProfileCounters = undefined;
    return verificationFallback ?? parsedDocument;
}
function validateIdentifierPunctuation(source, identifiers, diagnostics) {
    for (const identifier of identifiers) {
        for (let index = identifier.range.start; index < identifier.range.end; index++) {
            const character = source[index];
            if (character !== ':' && character !== ';' && character !== '.') {
                continue;
            }
            diagnostics.push({
                message: `The character "${character}" cannot appear in an identifier.`,
                range: { start: index, end: index + 1 }
            });
        }
    }
}
function findDeclarationStart(source, start, end) {
    let lineStart = start;
    while (lineStart <= end) {
        let articleStart = lineStart;
        while (articleStart < end &&
            (source[articleStart] === ' ' || source[articleStart] === '\t')) {
            articleStart++;
        }
        if (articleStart < end && !/\s/u.test(source[articleStart])) {
            const article = readWord(source, articleStart, end);
            let isIndentedDeclaration = false;
            if (article &&
                articleStart > lineStart &&
                (indefiniteArticles.has(article.value.toLowerCase()) ||
                    definiteArticles.has(article.value.toLowerCase()))) {
                let lineEnd = article.end;
                while (lineEnd < end &&
                    source[lineEnd] !== '\n' &&
                    source[lineEnd] !== '\r') {
                    lineEnd++;
                }
                isIndentedDeclaration =
                    findOperator(source, article.end, lineEnd) !== undefined;
            }
            if (article &&
                (articleStart === lineStart &&
                    (indefiniteArticles.has(article.value.toLowerCase()) ||
                        definiteArticles.has(article.value.toLowerCase())) ||
                    isIndentedDeclaration)) {
                return articleStart;
            }
        }
        while (lineStart < end &&
            source[lineStart] !== '\n' &&
            source[lineStart] !== '\r') {
            lineStart++;
        }
        if (lineStart >= end) {
            break;
        }
        if (source[lineStart] === '\r' &&
            lineStart + 1 < end &&
            source[lineStart + 1] === '\n') {
            lineStart += 2;
        }
        else {
            lineStart++;
        }
    }
    return undefined;
}
function setRoutineBodyRanges(source, routines, declarationRanges) {
    const routineStarts = routines
        .map(routine => routine.range.start)
        .sort((first, second) => first - second);
    const declarationStarts = declarationRanges
        .map(range => range.start)
        .sort((first, second) => first - second);
    let routineIndex = 0;
    let declarationIndex = 0;
    for (const routine of routines) {
        const bodyStart = routine.bodyRange.start;
        while (routineIndex < routineStarts.length &&
            routineStarts[routineIndex] <= routine.range.start) {
            routineIndex++;
        }
        while (declarationIndex < declarationStarts.length &&
            declarationStarts[declarationIndex] <= bodyStart) {
            declarationIndex++;
        }
        const nextRoutineStart = routineStarts[routineIndex] ?? source.length;
        const nextDeclarationStart = declarationStarts[declarationIndex] ?? source.length;
        routine.bodyRange.end = Math.min(nextRoutineStart, nextDeclarationStart, source.length);
    }
}
function getRoutineRegionKey(routine) {
    return routine.bindingId ?? JSON.stringify([
        routine.name.normalizedName,
        routine.qualifier,
        routine.parameters.map(parameter => parameter.type.normalizedName)
    ]);
}
function routineHasResolvedFieldTargets(routine) {
    return [
        ...routine.assignments.flatMap(assignment => assignment.fieldAccesses ?? []),
        ...routine.outputs.flatMap(output => output.fieldAccesses ?? []),
        ...routine.calls.flatMap(call => call.fieldAccesses ?? []),
        ...routine.processes.flatMap(process => process.fieldAccesses),
        ...routine.memoryDeallocations.flatMap(deallocation => deallocation.fieldAccesses ?? [])
    ].length > 0;
}
function routineHasExternalTypeReferenceRanges(routine) {
    const visited = new Set();
    const visit = (value) => {
        if (value === null || typeof value !== 'object') {
            return false;
        }
        if (visited.has(value)) {
            return false;
        }
        visited.add(value);
        if (Array.isArray(value)) {
            return value.some(visit);
        }
        const object = value;
        if (typeof object.name === 'string' &&
            typeof object.normalizedName === 'string' &&
            object.range !== null &&
            typeof object.range === 'object') {
            const range = object.range;
            if (range.start < routine.range.start ||
                range.end > routine.bodyRange.end) {
                return true;
            }
        }
        return Object.entries(object).some(([property, child]) => {
            if (property === 'target' &&
                child !== null &&
                typeof child === 'object' &&
                ('bodyRange' in child ||
                    (('kind' in child) &&
                        (child.kind === 'named' ||
                            child.kind === 'byte-array')))) {
                return false;
            }
            return visit(child);
        });
    };
    return visit(routine);
}
function reuseRoutineRegions(source, routines, previous) {
    const reused = new Set();
    if (!previous) {
        return reused;
    }
    const previousByRegion = new Map();
    const currentByRegion = new Map();
    const currentByIdentity = new Map();
    const oldToCurrent = new Map();
    const getRegionText = (regionSource, routine) => regionSource.slice(routine.range.start, routine.bodyRange.end).trimEnd();
    for (const routine of previous.routines) {
        const key = `${getRoutineRegionKey(routine)}\n${getRegionText(previous.source, routine)}`;
        const candidates = previousByRegion.get(key) ?? [];
        candidates.push(routine);
        previousByRegion.set(key, candidates);
    }
    for (const routine of routines) {
        const identity = getRoutineRegionKey(routine);
        const candidates = currentByIdentity.get(identity) ?? [];
        candidates.push(routine);
        currentByIdentity.set(identity, candidates);
        const key = `${identity}\n${getRegionText(source, routine)}`;
        const regionCandidates = currentByRegion.get(key) ?? [];
        regionCandidates.push(routine);
        currentByRegion.set(key, regionCandidates);
    }
    const mappedCurrentRoutines = new Set();
    const previousRoutines = previous.allRoutines;
    const routinesWithExternalTypeReferences = new Set(previous.routines.filter(routineHasExternalTypeReferenceRanges));
    for (const oldRoutine of previousRoutines) {
        const key = `${getRoutineRegionKey(oldRoutine)}\n${getRegionText(previous.source, oldRoutine)}`;
        const currentRoutine = currentByRegion.get(key)?.shift();
        if (currentRoutine) {
            oldToCurrent.set(oldRoutine, currentRoutine);
            mappedCurrentRoutines.add(currentRoutine);
        }
    }
    for (const oldRoutine of previousRoutines) {
        if (oldToCurrent.has(oldRoutine)) {
            continue;
        }
        const candidates = currentByIdentity.get(getRoutineRegionKey(oldRoutine));
        const currentIndex = candidates?.findIndex(candidate => !mappedCurrentRoutines.has(candidate)) ?? -1;
        if (currentIndex >= 0) {
            const currentRoutine = candidates[currentIndex];
            mappedCurrentRoutines.add(currentRoutine);
            oldToCurrent.set(oldRoutine, currentRoutine);
        }
    }
    for (const current of routines) {
        //const current = routines[index];
        const key = `${getRoutineRegionKey(current)}\n${getRegionText(source, current)}`;
        const previousRoutine = previousByRegion.get(key)?.shift();
        if (!previousRoutine ||
            routineHasResolvedFieldTargets(previousRoutine) ||
            routinesWithExternalTypeReferences.has(previousRoutine) ||
            !oldToCurrent.has(previousRoutine)) {
            continue;
        }
        const delta = current.range.start - previousRoutine.range.start;
        const clone = (value, visited = new Map()) => {
            if (value === null || typeof value !== 'object') {
                return value;
            }
            const routineTarget = oldToCurrent.get(value);
            if (routineTarget && !Object.is(value, previousRoutine)) {
                return routineTarget;
            }
            const existing = visited.get(value);
            if (existing) {
                return existing;
            }
            if (Array.isArray(value)) {
                const cloned = [];
                visited.set(value, cloned);
                for (const item of value) {
                    cloned.push(clone(item, visited));
                }
                return cloned;
            }
            const sourceObject = value;
            const cloned = {};
            visited.set(value, cloned);
            for (const [property, child] of Object.entries(sourceObject)) {
                if (property === 'target' &&
                    child !== null &&
                    typeof child === 'object') {
                    const currentRoutineTarget = oldToCurrent.get(child);
                    if (currentRoutineTarget) {
                        cloned[property] = currentRoutineTarget;
                    }
                    else if ('bodyRange' in child || 'kind' in child) {
                        cloned[property] = child;
                    }
                    else {
                        cloned[property] = clone(child, visited);
                    }
                    continue;
                }
                if ((property === 'start' || property === 'end') &&
                    typeof child === 'number' &&
                    typeof sourceObject.start === 'number' &&
                    typeof sourceObject.end === 'number' &&
                    sourceObject.start >= previousRoutine.range.start &&
                    sourceObject.end <= previousRoutine.bodyRange.end) {
                    cloned[property] = child + delta;
                }
                else if (property === 'scope' &&
                    child === previousRoutine.range.start) {
                    cloned[property] = current.range.start;
                }
                else {
                    cloned[property] = clone(child, visited);
                }
            }
            return cloned;
        };
        const rebased = clone(previousRoutine);
        Object.assign(current, rebased, {
            range: { ...current.range },
            bodyRange: { ...current.bodyRange }
        });
        reused.add(current);
    }
    return reused;
}
function createParserRegions(source, parserSource, declarations, globalVariables, routines, diagnostics, lexicallyComplete, syntaxDiagnostics = diagnostics) {
    const regions = [
        ...declarations.map(declaration => ({
            kind: 'type',
            name: declaration.name.normalizedName,
            range: { ...declaration.range }
        })),
        ...globalVariables.map(declaration => ({
            kind: 'global-variable',
            name: declaration.name.normalizedName,
            range: { ...declaration.range }
        })),
        ...routines.map(routine => ({
            kind: 'routine',
            name: routine.name.normalizedName,
            range: {
                start: routine.range.start,
                end: routine.bodyRange.end
            },
            headerRange: {
                start: routine.range.start,
                end: routine.bodyRange.start
            },
            bodyRange: { ...routine.bodyRange }
        }))
    ];
    regions.sort((first, second) => first.range.start - second.range.start ||
        first.range.end - second.range.end);
    const sortedDiagnostics = [...diagnostics].sort((first, second) => first.range.start - second.range.start ||
        first.range.end - second.range.end);
    const sortedSyntaxDiagnostics = [...syntaxDiagnostics].sort((first, second) => first.range.start - second.range.start ||
        first.range.end - second.range.end);
    let diagnosticIndex = 0;
    let syntaxDiagnosticIndex = 0;
    return regions.map(region => {
        while (diagnosticIndex < sortedDiagnostics.length &&
            sortedDiagnostics[diagnosticIndex].range.end <= region.range.start) {
            diagnosticIndex++;
        }
        const hasDiagnostic = diagnosticIndex < sortedDiagnostics.length &&
            sortedDiagnostics[diagnosticIndex].range.start < region.range.end;
        while (syntaxDiagnosticIndex < sortedSyntaxDiagnostics.length &&
            sortedSyntaxDiagnostics[syntaxDiagnosticIndex].range.end <=
                region.range.start) {
            syntaxDiagnosticIndex++;
        }
        const hasSyntaxDiagnostic = syntaxDiagnosticIndex < sortedSyntaxDiagnostics.length &&
            sortedSyntaxDiagnostics[syntaxDiagnosticIndex].range.start <
                region.range.end;
        const text = source.slice(region.range.start, region.range.end);
        const hasCompleteTerminatedBody = region.kind !== 'routine' ||
            hasCompleteRoutineBody(parserSource, region.bodyRange);
        const syntacticallyComplete = lexicallyComplete &&
            !hasSyntaxDiagnostic &&
            hasCompleteTerminatedBody;
        return {
            ...region,
            fingerprint: fingerprintRegion(region.kind, region.name, text),
            syntacticallyComplete,
            complete: syntacticallyComplete && !hasDiagnostic
        };
    });
}
function createReusableDeclarationIndex(previous) {
    const types = new Map();
    const globalVariables = new Map();
    if (!previous) {
        return { types, globalVariables };
    }
    const declarationsByRange = new Map();
    for (const declaration of previous.parsed.declarations) {
        declarationsByRange.set(`${declaration.range.start}:${declaration.range.end}`, declaration);
    }
    const variablesByRange = new Map();
    for (const declaration of previous.parsed.globalVariables) {
        variablesByRange.set(`${declaration.range.start}:${declaration.range.end}`, declaration);
    }
    for (const region of previous.parsed.regions) {
        if (!region.complete || region.kind === 'routine') {
            continue;
        }
        const key = fingerprintRegion(region.kind, '', previous.source.slice(region.range.start, region.range.end));
        if (region.kind === 'type') {
            const declaration = declarationsByRange.get(`${region.range.start}:${region.range.end}`);
            if (declaration) {
                const candidates = types.get(key) ?? [];
                candidates.push({ region, declaration, source: previous.source });
                types.set(key, candidates);
            }
        }
        else {
            const declaration = variablesByRange.get(`${region.range.start}:${region.range.end}`);
            if (declaration) {
                const candidates = globalVariables.get(key) ?? [];
                candidates.push({ region, declaration, source: previous.source });
                globalVariables.set(key, candidates);
            }
        }
    }
    return { types, globalVariables };
}
function takeReusableDeclaration(candidatesByFingerprint, kind, source, range) {
    const text = source.slice(range.start, range.end);
    const key = fingerprintRegion(kind, '', text);
    const candidates = candidatesByFingerprint.get(key);
    while (candidates?.length) {
        const candidate = candidates.shift();
        if (candidate.region.kind === kind &&
            candidate.region.complete &&
            candidate.region.fingerprint.length > 0 &&
            candidate.source.slice(candidate.region.range.start, candidate.region.range.end) === text) {
            return candidate;
        }
    }
    return undefined;
}
function rebaseParsedRegion(value, delta, scopeRebase) {
    const clone = (current, visited) => {
        if (current === null || typeof current !== 'object') {
            return current;
        }
        const existing = visited.get(current);
        if (existing) {
            return existing;
        }
        if (Array.isArray(current)) {
            const result = [];
            visited.set(current, result);
            for (const item of current) {
                result.push(clone(item, visited));
            }
            return result;
        }
        const sourceObject = current;
        const result = {};
        visited.set(current, result);
        for (const [property, child] of Object.entries(sourceObject)) {
            if ((property === 'start' || property === 'end') &&
                typeof child === 'number' &&
                typeof sourceObject.start === 'number' &&
                typeof sourceObject.end === 'number') {
                result[property] = child + delta;
            }
            else if (property === 'scope' &&
                scopeRebase &&
                child === scopeRebase.from) {
                result[property] = scopeRebase.to;
            }
            else {
                result[property] = clone(child, visited);
            }
        }
        return result;
    };
    return clone(value, new Map());
}
function parserRegionRangeKey(kind, range) {
    return `${kind}:${range.start}:${range.end}`;
}
function getParserRegionKeysByRange(regions) {
    const occurrences = new Map();
    const keys = new Map();
    for (const region of regions) {
        const identity = `${region.kind}\u0000${region.fingerprint}`;
        const occurrence = occurrences.get(identity) ?? 0;
        occurrences.set(identity, occurrence + 1);
        keys.set(parserRegionRangeKey(region.kind, region.range), getParserRegionKey(region, occurrence));
    }
    return keys;
}
function reuseSemanticDeclarationRegions(source, currentRegions, declarations, globalVariables, previous) {
    const regionKeys = new Set();
    const previousDeclarationsByRange = new Map(previous.parsed.declarations.map(declaration => [
        parserRegionRangeKey('type', declaration.range),
        declaration
    ]));
    const previousVariablesByRange = new Map(previous.parsed.globalVariables.map(declaration => [
        parserRegionRangeKey('global-variable', declaration.range),
        declaration
    ]));
    const previousRegionKeysByRange = getParserRegionKeysByRange(previous.parsed.regions);
    const previousRegionsByKey = new Map();
    for (const region of previous.parsed.regions) {
        const key = previousRegionKeysByRange.get(parserRegionRangeKey(region.kind, region.range));
        if (key) {
            previousRegionsByKey.set(key, region);
        }
    }
    const currentKeysByRange = getParserRegionKeysByRange(currentRegions);
    const currentRegionsByRange = new Map(currentRegions.map(region => [
        parserRegionRangeKey(region.kind, region.range),
        region
    ]));
    const replaceDeclarations = (kind, current, previousByRange) => {
        return current.map(declaration => {
            const currentRangeKey = parserRegionRangeKey(kind, declaration.range);
            const currentKey = currentKeysByRange.get(currentRangeKey);
            const currentRegion = currentRegionsByRange.get(currentRangeKey);
            if (!currentKey ||
                !currentRegion ||
                !currentRegion.syntacticallyComplete ||
                !previous.regionKeys.has(currentKey)) {
                return declaration;
            }
            const previousRegion = previousRegionsByKey.get(currentKey);
            if (!previousRegion ||
                previousRegion.kind !== kind ||
                !previousRegion.complete) {
                return declaration;
            }
            const previousText = previous.source.slice(previousRegion.range.start, previousRegion.range.end);
            const currentText = source.slice(currentRegion.range.start, currentRegion.range.end);
            if (previousText !== currentText) {
                return declaration;
            }
            const previousDeclaration = previousByRange.get(parserRegionRangeKey(kind, previousRegion.range));
            if (!previousDeclaration) {
                return declaration;
            }
            regionKeys.add(currentKey);
            return rebaseParsedRegion(previousDeclaration, currentRegion.range.start - previousRegion.range.start);
        });
    };
    return {
        declarations: replaceDeclarations('type', declarations, previousDeclarationsByRange),
        globalVariables: replaceDeclarations('global-variable', globalVariables, previousVariablesByRange),
        regionKeys
    };
}
function resetTypeAliasFields(source, fields) {
    for (const field of fields ?? []) {
        if (field.kind === 'named' && field.usesTypeAlias) {
            field.type = createTypeReference(source, field.name.range);
        }
    }
}
function fingerprintRegion(kind, name, source) {
    let hash = 2166136261;
    for (let index = 0; index < source.length; index++) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${kind}:${name}:${source.length}:${(hash >>> 0).toString(16)}`;
}
function hasCompleteRoutineBody(source, bodyRange) {
    let segmentStart = bodyRange.start;
    let periodIndex = findDeclarationPeriod(source, segmentStart);
    if (periodIndex === -1 || periodIndex >= bodyRange.end) {
        return false;
    }
    while (periodIndex !== -1 && periodIndex < bodyRange.end) {
        segmentStart = periodIndex + 1;
        periodIndex = findDeclarationPeriod(source, segmentStart);
    }
    return trimRange(source, segmentStart, bodyRange.end).start === bodyRange.end;
}
function resolveRoutineCalls(source, routines, globalVariables, symbols, diagnostics, routineCandidates = routines, cacheRoutineArgumentTypes = true, preferMostSpecificCandidates = true) {
    const previousPreference = preferMostSpecificRoutineCandidates;
    preferMostSpecificRoutineCandidates = preferMostSpecificCandidates;
    try {
        resolveRoutineCallsCore(source, routines, globalVariables, symbols, diagnostics, routineCandidates, cacheRoutineArgumentTypes);
    }
    finally {
        preferMostSpecificRoutineCandidates = previousPreference;
    }
}
function resolveRoutineCallsCore(source, routines, globalVariables, symbols, diagnostics, routineCandidates, cacheRoutineArgumentTypes) {
    const globalVariableSymbols = new GlobalVariableSymbolTable(globalVariables);
    for (const routine of routines) {
        const body = source.slice(routine.bodyRange.start, routine.bodyRange.end);
        let hasValidBooleanReturn = false;
        let hasDecodeInstruction = false;
        if (!body.trim()) {
            diagnostics.push({
                message: `Routine "${routine.name.name}" has no statements.`,
                range: { start: routine.bodyRange.start, end: routine.bodyRange.start },
                severity: 'hint'
            });
        }
        let statementStart = routine.bodyRange.start;
        let periodIndex = findDeclarationPeriod(source, statementStart);
        while (periodIndex !== -1 && periodIndex < routine.bodyRange.end) {
            const statementRange = trimRange(source, statementStart, periodIndex);
            if (statementRange.start < statementRange.end) {
                if (activeRoutineResolutionProfileCounters) {
                    activeRoutineResolutionProfileCounters.statementsVisited++;
                }
                const result = processRoutineStatementWorkItem(source, statementRange, periodIndex, routine, routineCandidates, globalVariableSymbols, symbols, diagnostics, cacheRoutineArgumentTypes);
                hasDecodeInstruction ||= result.hasDecodeInstruction;
                hasValidBooleanReturn ||= result.hasValidBooleanReturn;
            }
            statementStart = periodIndex + 1;
            periodIndex = findDeclarationPeriod(source, statementStart);
        }
        const seenLocalRanges = new Set();
        routine.localVariables = routine.localVariables.filter(variable => {
            const key = `${variable.name.range.start}:${variable.name.range.end}`;
            if (seenLocalRanges.has(key)) {
                return false;
            }
            seenLocalRanges.add(key);
            return true;
        });
        if (routine.isBooleanFunction &&
            !hasValidBooleanReturn &&
            !hasDecodeInstruction) {
            diagnostics.push({
                message: 'Boolean functions should contain a valid "Say yes" or "Say no" statement.',
                range: routine.name.range
            });
        }
        routine.loopBlocks = buildRoutineLoopBlocks(routine);
    }
}
function getRoutineStatementWorkItems(source, routine) {
    const workItems = [];
    let statementStart = routine.bodyRange.start;
    let periodIndex = findDeclarationPeriod(source, statementStart);
    while (periodIndex !== -1 && periodIndex < routine.bodyRange.end) {
        const range = trimRange(source, statementStart, periodIndex);
        if (range.start < range.end) {
            workItems.push({ range });
        }
        statementStart = periodIndex + 1;
        periodIndex = findDeclarationPeriod(source, statementStart);
    }
    return workItems;
}
function resolveRoutineStatementWorkItem(source, routine, workItem, routineCandidates, globalVariables, symbols, state, finalWorkItem, cacheRoutineArgumentTypes = true, globalVariableSymbols) {
    const periodIndex = findDeclarationPeriod(source, workItem.range.start);
    if (periodIndex === -1 ||
        periodIndex >= routine.bodyRange.end ||
        periodIndex < workItem.range.end) {
        throw new Error('Routine statement work item is outside its routine body.');
    }
    const diagnostics = [];
    const result = processRoutineStatementWorkItem(source, workItem.range, periodIndex, routine, routineCandidates, globalVariableSymbols ?? new GlobalVariableSymbolTable(globalVariables), symbols, diagnostics, cacheRoutineArgumentTypes);
    const nextState = {
        hasValidBooleanReturn: state.hasValidBooleanReturn || result.hasValidBooleanReturn,
        hasDecodeInstruction: state.hasDecodeInstruction || result.hasDecodeInstruction
    };
    const validationDiagnostics = [];
    validateRoutineVariableNames([routine], validationDiagnostics);
    diagnostics.push(...validationDiagnostics.filter(diagnostic => diagnostic.range.start >= workItem.range.start &&
        diagnostic.range.end <= workItem.range.end));
    if (finalWorkItem) {
        if (routine.isBooleanFunction &&
            !nextState.hasValidBooleanReturn &&
            !nextState.hasDecodeInstruction) {
            diagnostics.push({
                message: 'Boolean functions should contain a valid "Say yes" or "Say no" statement.',
                range: routine.name.range
            });
        }
        const seenLocalRanges = new Set();
        routine.localVariables = routine.localVariables.filter(variable => {
            const key = `${variable.name.range.start}:${variable.name.range.end}`;
            if (seenLocalRanges.has(key)) {
                return false;
            }
            seenLocalRanges.add(key);
            return true;
        });
    }
    routine.loopBlocks = buildRoutineLoopBlocks(routine);
    return { diagnostics, state: nextState };
}
function processRoutineStatementWorkItem(source, statementRange, periodIndex, routine, routineCandidates, globalVariableSymbols, symbols, diagnostics, cacheRoutineArgumentTypes) {
    const conditional = parseConditionalBlock(source, statementRange, periodIndex, routineCandidates, routine, globalVariableSymbols, symbols, diagnostics);
    let hasValidBooleanReturn = false;
    let hasDecodeInstruction = false;
    if (conditional) {
        routine.conditionals.push(conditional.block);
        routine.statements.push(...conditional.block.statements);
        if (conditional.nestedRange) {
            diagnostics.push({
                message: 'Conditional blocks cannot be nested.',
                range: conditional.nestedRange
            });
        }
        for (const conditionalStatement of conditional.block.statements) {
            hasDecodeInstruction = isIntelInstruction(source, conditionalStatement) || hasDecodeInstruction;
            if (!conditional.nestedRange ||
                conditionalStatement.start < conditional.nestedRange.start) {
                hasValidBooleanReturn = processRoutineStatement(source, conditionalStatement, routine, routineCandidates, globalVariableSymbols, symbols, diagnostics, cacheRoutineArgumentTypes) || hasValidBooleanReturn;
            }
        }
    }
    else {
        routine.statements.push(statementRange);
        hasDecodeInstruction = isIntelInstruction(source, statementRange);
        hasValidBooleanReturn = processRoutineStatement(source, statementRange, routine, routineCandidates, globalVariableSymbols, symbols, diagnostics, cacheRoutineArgumentTypes);
    }
    return { hasValidBooleanReturn, hasDecodeInstruction };
}
function buildRoutineLoopBlocks(routine) {
    const instructions = [...routine.loopInstructions].sort((first, second) => first.range.start - second.range.start);
    const explicitStarts = instructions.filter(instruction => instruction.kind === 'loop');
    const pending = [];
    const blocks = [];
    for (const instruction of instructions) {
        if (instruction.kind === 'loop') {
            pending.push(instruction);
            continue;
        }
        if (instruction.kind !== 'repeat' ||
            routine.conditionals.some(conditional => instruction.range.start >= conditional.bodyRange.start &&
                instruction.range.end <= conditional.bodyRange.end)) {
            continue;
        }
        const startInstruction = pending.pop();
        if (!startInstruction) {
            continue;
        }
        const bodyRange = {
            start: startInstruction.range.end,
            end: instruction.range.start
        };
        blocks.push({
            kind: 'explicit',
            range: {
                start: startInstruction.range.start,
                end: instruction.range.end
            },
            bodyRange,
            startInstruction,
            endInstruction: instruction,
            complete: true
        });
    }
    for (const startInstruction of pending) {
        const bodyRange = {
            start: startInstruction.range.end,
            end: routine.bodyRange.end
        };
        blocks.push({
            kind: 'explicit',
            range: {
                start: startInstruction.range.start,
                end: routine.bodyRange.end
            },
            bodyRange,
            startInstruction,
            complete: false
        });
    }
    if (explicitStarts.length === 0 &&
        instructions.some(instruction => instruction.kind === 'repeat')) {
        blocks.push({
            kind: 'implicit',
            range: { ...routine.bodyRange },
            bodyRange: { ...routine.bodyRange },
            complete: true
        });
    }
    return blocks.sort((first, second) => first.range.start - second.range.start ||
        second.range.end - first.range.end);
}
function validateRoutineVariableNames(routines, diagnostics) {
    for (const routine of routines) {
        const declarations = [
            ...routine.parameters,
            ...(routine.returnParameter ? [routine.returnParameter] : []),
            ...routine.localVariables,
            ...routine.calls.flatMap(call => call.localVariables ?? []),
            ...routine.processes.flatMap(process => process.returnVariable && !process.returnVariableIsReference
                ? [process.returnVariable]
                : [])
        ];
        const names = new Map();
        const seenRanges = new Set();
        for (const declaration of declarations) {
            const { name } = declaration;
            const rangeKey = `${name.range.start}:${name.range.end}`;
            if (seenRanges.has(rangeKey)) {
                continue;
            }
            seenRanges.add(rangeKey);
            const previousDeclaration = names.get(name.normalizedName);
            if (previousDeclaration &&
                'implicit' in previousDeclaration &&
                previousDeclaration.implicit &&
                'implicit' in declaration &&
                declaration.implicit &&
                previousDeclaration.type.normalizedName === declaration.type.normalizedName) {
                continue;
            }
            if (previousDeclaration) {
                diagnostics.push({
                    message: `Local variable "${name.name}" is already declared in this routine.`,
                    range: name.range
                });
            }
            else {
                names.set(name.normalizedName, declaration);
            }
        }
    }
}
function processRoutineStatement(source, statement, caller, routines, globalVariables, symbols, diagnostics, cacheRoutineArgumentTypes = true) {
    if (!activeRoutineResolutionProfileCounters) {
        return processRoutineStatementCore(source, statement, caller, routines, globalVariables, symbols, diagnostics, cacheRoutineArgumentTypes);
    }
    return profileRoutineResolutionHelper('processRoutineStatement', statement, () => processRoutineStatementCore(source, statement, caller, routines, globalVariables, symbols, diagnostics, cacheRoutineArgumentTypes));
}
function processRoutineStatementCore(source, statement, caller, routines, globalVariables, symbols, diagnostics, cacheRoutineArgumentTypes = true) {
    const statementDiagnosticStart = diagnostics.length;
    const statementKeyword = readWord(source, statement.start, statement.end);
    if (statementKeyword?.value.toLowerCase() === 'employ') {
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.callAttempts++;
        }
        const employedRoutine = trimRange(source, statementKeyword.end, statement.end);
        const routineNameMatches = {
            matches: []
        };
        const call = resolveRoutineCall(source, employedRoutine, routines, caller, globalVariables, symbols, diagnostics, routineNameMatches, cacheRoutineArgumentTypes);
        if (call) {
            if (activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters.callsResolved++;
            }
            caller.calls.push(call);
            if (call.localVariables) {
                caller.localVariables.push(...call.localVariables);
            }
            return false;
        }
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.callsUnresolved++;
        }
        diagnostics.length = statementDiagnosticStart;
        diagnoseUnresolvedRoutineCall(source, employedRoutine, caller, globalVariables, symbols, diagnostics, routines, routineNameMatches.matches);
        return false;
    }
    for (const localVariable of parseRoutineStatementLocalVariables(source, statement, symbols, routines)) {
        const existingVariable = findRoutineVariableExact(caller, localVariable.name.normalizedName);
        if (existingVariable &&
            existingVariable.type.normalizedName === localVariable.type.normalizedName) {
            continue;
        }
        caller.localVariables.push(localVariable);
    }
    if (statementKeyword?.value.toLowerCase() === 'put') {
        const destinationMarker = ['into', 'to', 'in', 'at', 'onto', 'on']
            .map(marker => findWordOutsideStrings(source, statementKeyword.end, statement.end, marker))
            .filter((marker) => marker !== undefined)
            .sort((first, second) => first.start - second.start)[0];
        if (destinationMarker) {
            const targetRange = trimRange(source, destinationMarker.end, statement.end);
            const targetArticle = readWord(source, targetRange.start, targetRange.end);
            const targetTextWords = source
                .slice(targetRange.start, targetRange.end)
                .match(/\p{L}+/gu) ?? [];
            const hasDeContractedTypeArticle = targetTextWords.some(word => {
                const normalizedWord = word.toLowerCase();
                return (!indefiniteArticles.has(normalizedWord) &&
                    isIndefiniteArticleOrDeContraction(normalizedWord));
            });
            if (targetArticle &&
                (indefiniteArticles.has(targetArticle.value.toLowerCase()) ||
                    hasDeContractedTypeArticle)) {
                const possessiveMarker = findStructureAccessMarkers(source, targetRange).find(marker => isPossessiveStructureAccessMarker(source.slice(marker.start, marker.end)));
                const declarationRange = possessiveMarker
                    ? trimRange(source, targetRange.start, possessiveMarker.start)
                    : targetRange;
                const localVariable = parseLocalVariableDeclaration(source, declarationRange, symbols, hasDeContractedTypeArticle);
                if (localVariable) {
                    caller.localVariables.push(localVariable);
                }
            }
        }
    }
    const statementKind = statementKeyword?.value.toLowerCase();
    if (statementKind === 'say' || statementKind === 'exit') {
        caller.returnStatements.push({
            kind: statementKind === 'say' ? 'boolean-return' : 'return',
            range: statement
        });
    }
    if (validatePreserveStatement(source, statement, caller, globalVariables, diagnostics)) {
        return false;
    }
    if (statementKind === 'put' &&
        findRoutineNameMatches(source, statement, routines).length > 0) {
        const callDiagnosticStart = diagnostics.length;
        const call = resolveRoutineCall(source, statement, routines, caller, globalVariables, symbols, diagnostics, undefined, cacheRoutineArgumentTypes);
        if (call) {
            if (activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters.callAttempts++;
                activeRoutineResolutionProfileCounters.callsResolved++;
            }
            caller.calls.push(call);
            if (call.localVariables) {
                caller.localVariables.push(...call.localVariables);
            }
            const destinationMarker = ['into', 'to', 'in', 'at', 'onto', 'on']
                .map(marker => findWordOutsideStrings(source, statementKeyword.end, statement.end, marker))
                .filter((marker) => marker !== undefined)
                .sort((first, second) => first.start - second.start)[0];
            if (destinationMarker) {
                const targetRange = trimRange(source, destinationMarker.end, statement.end);
                const targetArticle = readWord(source, targetRange.start, targetRange.end);
                const declaresLocalVariable = call.localVariables?.some(local => local.range.start >= targetRange.start &&
                    local.range.end <= targetRange.end);
                if (declaresLocalVariable &&
                    targetArticle &&
                    indefiniteArticles.has(targetArticle.value.toLowerCase())) {
                    const expression = parseRoutineExpression(source, trimRange(source, statementKeyword.end, destinationMarker.start), []);
                    if (expression) {
                        call.fieldAccesses ??= [];
                        call.variableAccesses ??= [];
                        resolveExpressionFieldAccesses(source, expression, caller, routines, globalVariables, symbols, [], call.fieldAccesses, call.variableAccesses);
                    }
                }
            }
            return false;
        }
        diagnostics.length = callDiagnosticStart;
    }
    if (statementKeyword &&
        ['put', 'write'].includes(statementKind ?? '')) {
        const destinationMarker = ['into', 'to', 'in', 'at', 'onto', 'on']
            .map(marker => findWordOutsideStrings(source, statementKeyword.end, statement.end, marker))
            .filter((marker) => marker !== undefined)
            .sort((first, second) => first.start - second.start)[0];
        if (destinationMarker) {
            resolveFieldAccessRange(source, trimRange(source, statementKeyword.end, destinationMarker.start), caller, routines, globalVariables, symbols, diagnostics);
        }
    }
    const assignment = parseRoutineAssignment(source, statement, diagnostics);
    if (assignment) {
        const fieldAccesses = [];
        const variableAccesses = [];
        resolveExpressionFieldAccesses(source, assignment.expression, caller, routines, globalVariables, symbols, [], fieldAccesses, variableAccesses);
        resolveRoutineArgumentType(source, assignment.target.range, caller, globalVariables, symbols, fieldAccesses, routines, [], variableAccesses, hasContractedDefiniteArticleBefore(source, assignment.target.range.start, assignment.range.start), diagnostics);
        assignment.fieldAccesses = fieldAccesses;
        assignment.variableAccesses = variableAccesses;
        caller.assignments.push(assignment);
        return false;
    }
    const output = parseRoutineOutput(source, statement, diagnostics);
    if (output) {
        const fieldAccesses = [];
        const variableAccesses = [];
        resolveExpressionFieldAccesses(source, output.expression, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses, variableAccesses);
        output.fieldAccesses = fieldAccesses;
        output.variableAccesses = variableAccesses;
        caller.outputs.push(output);
        return false;
    }
    if (validateSayStatement(source, statement, caller, globalVariables, caller.returnStatements.find(returnStatement => returnStatement.kind === 'boolean-return' &&
        returnStatement.range.start === statement.start &&
        returnStatement.range.end === statement.end), diagnostics)) {
        return true;
    }
    if (validateReturnStatement(source, statement, diagnostics)) {
        return false;
    }
    const decodeInstruction = parseDecodeStatement(source, statement, diagnostics);
    if (decodeInstruction) {
        caller.simpleInstructions.push(decodeInstruction);
        return false;
    }
    const pushInstruction = parsePushStatement(source, statement, caller, routines, globalVariables, symbols, diagnostics);
    if (pushInstruction) {
        caller.simpleInstructions.push(pushInstruction);
        return false;
    }
    const firstWord = readWord(source, statement.start, statement.end);
    if (validateMemoryAllocationStatement(source, statement, caller, globalVariables, symbols, diagnostics)) {
        return false;
    }
    if (validateRoutineAddressStatement(source, statement, caller, routines, globalVariables, symbols, diagnostics, cacheRoutineArgumentTypes)) {
        return false;
    }
    const loopInstruction = parseLoopInstruction(source, statement, diagnostics);
    if (loopInstruction) {
        caller.loopInstructions.push(loopInstruction);
        return false;
    }
    if (firstWord?.value.toLowerCase() === 'call') {
        const process = parseRoutineProcess(source, statement, caller, routines, globalVariables, symbols, diagnostics);
        if (process) {
            caller.processes.push(process);
            if (process.returnVariable && !process.returnVariableIsReference) {
                caller.localVariables.push(process.returnVariable);
            }
        }
        return false;
    }
    const routineNameMatches = {
        matches: []
    };
    if (activeRoutineResolutionProfileCounters) {
        activeRoutineResolutionProfileCounters.callAttempts++;
    }
    const call = resolveRoutineCall(source, statement, routines, caller, globalVariables, symbols, diagnostics, routineNameMatches, cacheRoutineArgumentTypes);
    if (call) {
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.callsResolved++;
        }
        caller.calls.push(call);
        if (call.localVariables) {
            caller.localVariables.push(...call.localVariables);
        }
    }
    else {
        for (let index = statementDiagnosticStart; index < diagnostics.length; index++) {
            const diagnostic = diagnostics[index];
            if (diagnostic.message.startsWith('Ambiguous structure field access') &&
                diagnostic.range.start >= statement.start &&
                diagnostic.range.end <= statement.end) {
                return false;
            }
        }
        if (validateMemoryDeallocationStatement(source, statement, caller, routines, globalVariables, symbols)) {
            return false;
        }
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.callsUnresolved++;
        }
        diagnoseUnresolvedRoutineCall(source, statement, caller, globalVariables, symbols, diagnostics, routines, routineNameMatches.matches);
    }
    return false;
}
function parseConditionalBlock(source, statement, blockEnd, routines, caller, globalVariables, symbols, diagnostics) {
    if (!activeRoutineResolutionProfileCounters) {
        return parseConditionalBlockCore(source, statement, blockEnd, routines, caller, globalVariables, symbols, diagnostics);
    }
    return profileRoutineResolutionHelper('parseConditionalBlock', statement, () => parseConditionalBlockCore(source, statement, blockEnd, routines, caller, globalVariables, symbols, diagnostics));
}
function parseConditionalBlockCore(source, statement, blockEnd, routines, caller, globalVariables, symbols, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword || keyword.value.toLowerCase() !== 'if') {
        return undefined;
    }
    let inString = false;
    let parenthesisDepth = 0;
    let comma = -1;
    for (let index = keyword.end; index < blockEnd; index++) {
        const character = source[index];
        if (character === '"') {
            if (!inString) {
                inString = true;
            }
            else if (source[index + 1] === '"') {
                index++;
            }
            else {
                inString = false;
            }
            continue;
        }
        if (inString) {
            continue;
        }
        if (character === '(') {
            parenthesisDepth++;
        }
        else if (character === ')' && parenthesisDepth > 0) {
            parenthesisDepth--;
        }
        else if (character === ',' && parenthesisDepth === 0) {
            comma = index;
            break;
        }
    }
    if (comma === -1 || comma >= blockEnd) {
        return undefined;
    }
    const conditionRange = trimRange(source, keyword.end, comma);
    const condition = resolveBooleanCondition(source, conditionRange, routines, caller, globalVariables, symbols, diagnostics);
    if (activeRoutineResolutionProfileCounters) {
        activeRoutineResolutionProfileCounters.callAttempts++;
        if (condition && 'call' in condition) {
            activeRoutineResolutionProfileCounters.callsResolved++;
        }
        else {
            activeRoutineResolutionProfileCounters.callsUnresolved++;
        }
    }
    if (condition && 'diagnostic' in condition) {
        diagnostics.push(condition.diagnostic);
    }
    else if (!condition) {
        const hasAmbiguousFieldAccess = diagnostics.some(diagnostic => diagnostic.message.startsWith('Ambiguous structure field access') &&
            diagnostic.range.start >= conditionRange.start &&
            diagnostic.range.end <= conditionRange.end);
        if (!hasAmbiguousFieldAccess) {
            diagnostics.push({
                message: `No boolean function found for condition "${source.slice(conditionRange.start, conditionRange.end)}".`,
                range: conditionRange
            });
        }
    }
    else {
        const localVariables = condition.call.arguments.flatMap(argument => {
            const article = readWord(source, argument.range.start, argument.range.end);
            if (!article ||
                !indefiniteArticles.has(article.value.toLowerCase())) {
                return [];
            }
            const localVariable = parseLocalVariableDeclaration(source, argument.range, symbols);
            return localVariable ? [localVariable] : [];
        });
        if (localVariables.length > 0) {
            condition.call.localVariables = [
                ...(condition.call.localVariables ?? []),
                ...localVariables
            ];
            caller.localVariables.push(...localVariables);
        }
        caller.calls.push(condition.call);
    }
    const resolvedCondition = condition && 'call' in condition
        ? condition
        : undefined;
    const bodyRange = trimRange(source, comma + 1, blockEnd);
    const statements = [];
    const quotedRanges = findQuotedRanges(source, bodyRange);
    let quotedRangeIndex = 0;
    let nestedRange;
    let statementStart = bodyRange.start;
    for (let index = bodyRange.start; index <= bodyRange.end; index++) {
        if (index !== bodyRange.end) {
            while (quotedRangeIndex < quotedRanges.length &&
                quotedRanges[quotedRangeIndex].end <= index) {
                quotedRangeIndex++;
            }
            const quotedRange = quotedRanges[quotedRangeIndex];
            if (source[index] !== ';' ||
                quotedRange &&
                    index >= quotedRange.start &&
                    index < quotedRange.end) {
                continue;
            }
        }
        const childStatement = trimRange(source, statementStart, index);
        if (childStatement.start < childStatement.end) {
            const childKeyword = readWord(source, childStatement.start, childStatement.end);
            if (childKeyword?.value.toLowerCase() === 'if') {
                nestedRange ??= { start: childStatement.start, end: childKeyword.end };
            }
            statements.push(childStatement);
        }
        statementStart = index + 1;
    }
    return {
        block: {
            condition: createTypeReference(source, conditionRange),
            conditionArguments: resolvedCondition?.call.arguments ?? [],
            target: resolvedCondition?.call.target,
            predicateCall: resolvedCondition?.call,
            bodyRange,
            statements,
            range: { start: statement.start, end: blockEnd + 1 }
        },
        nestedRange
    };
}
function resolveBooleanCondition(source, condition, routines, caller, globalVariables, symbols, diagnostics) {
    if (!activeRoutineResolutionProfileCounters) {
        return resolveBooleanConditionCore(source, condition, routines, caller, globalVariables, symbols, diagnostics);
    }
    return profileRoutineResolutionHelper('resolveBooleanCondition', condition, () => resolveBooleanConditionCore(source, condition, routines, caller, globalVariables, symbols, diagnostics));
}
function findNilComparison(source, condition) {
    const quotedRanges = findQuotedRanges(source, condition);
    const words = /\b(?:isn't|is)\b/giu;
    words.lastIndex = condition.start;
    let match;
    let quotedRangeIndex = 0;
    while ((match = words.exec(source)) && match.index < condition.end) {
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= match.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            match.index >= quotedRange.start &&
            match.index < quotedRange.end) {
            continue;
        }
        const value = trimRange(source, match.index + match[0].length, condition.end);
        const valueName = normalizeTypeName(source.slice(value.start, value.end));
        if (nullLiteralWords.has(valueName) ||
            /^not\s+nil$/iu.test(valueName)) {
            const left = trimRange(source, condition.start, match.index);
            if (left.start < left.end) {
                return {
                    operator: { start: match.index, end: match.index + match[0].length },
                    value: left
                };
            }
        }
    }
    return undefined;
}
function findBooleanConditionArgumentStart(source, argument, parameter, caller, globalVariables, symbols, routines) {
    const firstWord = readWord(source, argument.start, argument.end);
    const argumentText = source.slice(argument.start, argument.end);
    const quotedRanges = findQuotedRanges(source, argument);
    let quotedRangeIndex = 0;
    const candidateWords = /\p{L}+/gu;
    candidateWords.lastIndex = argument.start;
    let candidateMatch;
    while ((candidateMatch = candidateWords.exec(source)) &&
        candidateMatch.index < argument.end) {
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= candidateMatch.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            candidateMatch.index >= quotedRange.start &&
            candidateMatch.index < quotedRange.end) {
            continue;
        }
        const candidateRange = trimRange(source, candidateMatch.index, argument.end);
        const actualType = resolveRoutineArgumentType(source, candidateRange, caller, globalVariables, symbols, [], routines, [], [], false);
        if (actualType &&
            getRoutineArgumentTypeDistance(actualType, parameter.type.name, symbols) !== undefined) {
            return candidateRange;
        }
    }
    const hasCaretOfPrefix = /^the\s+(?:\p{L}+\s+)*caret\s+of\b/iu.test(argumentText);
    if (firstWord &&
        getRoutineArgumentArticle(firstWord.value) &&
        !hasCaretOfPrefix) {
        return undefined;
    }
    quotedRangeIndex = 0;
    const wordPattern = /\p{L}+/gu;
    wordPattern.lastIndex = argument.start;
    const words = [];
    let match;
    while ((match = wordPattern.exec(source)) &&
        match.index < argument.end) {
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= match.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            match.index >= quotedRange.start &&
            match.index < quotedRange.end) {
            continue;
        }
        words.push(match);
    }
    const parameterStart = findRoutineParameterStart(words, 0, argument.end, parameter);
    if (!parameterStart ||
        words[parameterStart.wordIndex].index === argument.start) {
        return undefined;
    }
    const start = words[parameterStart.wordIndex].index;
    const prefixWords = source
        .slice(argument.start, start)
        .match(/\p{L}+/gu)
        ?.map(prefixWord => prefixWord.toLowerCase()) ?? [];
    const isDefiniteArticleCaretOfPrefix = prefixWords.length >= 3 &&
        definiteArticles.has(prefixWords[0]) &&
        prefixWords.includes('caret') &&
        prefixWords[prefixWords.length - 1] === 'of';
    if (prefixWords.length === 0 ||
        (!isDefiniteArticleCaretOfPrefix &&
            prefixWords.some(prefixWord => !routineNameDelimiters.has(prefixWord) &&
                !conjunctions.has(prefixWord)))) {
        return undefined;
    }
    const candidateRange = trimRange(source, start, argument.end);
    const actualType = resolveRoutineArgumentType(source, candidateRange, caller, globalVariables, symbols, [], routines, [], [], false);
    if (actualType &&
        getRoutineArgumentTypeDistance(actualType, parameter.type.name, symbols) !== undefined) {
        return candidateRange;
    }
    return undefined;
}
function resolveBooleanConditionCore(source, condition, routines, caller, globalVariables, symbols, diagnostics) {
    const nilComparison = source.slice(condition.start, condition.end)
        .includes("'s")
        ? findNilComparison(source, condition)
        : undefined;
    if (nilComparison) {
        const fieldAccesses = [];
        const computedFieldAccesses = [];
        const variableAccesses = [];
        resolveRoutineExpressionType(source, nilComparison.value, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics);
        resolveRoutineArgumentType(source, nilComparison.value, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, false, diagnostics);
        return {
            call: {
                name: createTypeReference(source, nilComparison.operator),
                arguments: [createTypeReference(source, nilComparison.value)],
                fieldAccesses,
                computedFieldAccesses,
                variableAccesses
            },
            distance: 0
        };
    }
    const conditionSource = maskBooleanConditionNegation(source, condition, routines);
    const conditionName = normalizeRoutineName(conditionSource.slice(condition.start, condition.end));
    const alternateConditionName = normalizeRoutineName(conditionSource
        .slice(condition.start, condition.end)
        .replace(/\bnothing\b/giu, 'something'));
    const routineNameIndex = getRoutineNameIndex(routines);
    const exact = [
        conditionName,
        alternateConditionName
    ].flatMap(name => routineNameIndex.byNormalizedName.get(name) ?? [])
        .find(candidate => candidate.routine.isBooleanFunction &&
        candidate.parameters.length === 0);
    if (exact) {
        return {
            call: {
                name: createTypeReference(source, condition),
                arguments: [],
                target: exact.routine
            },
            distance: 0
        };
    }
    const matches = [];
    const outOfRangeIntegerMatches = [];
    const nameMatches = findRoutineNameMatches(conditionSource, condition, routines, true);
    if (activeRoutineResolutionProfileCounters) {
        activeRoutineResolutionProfileCounters.nameCandidatesExamined +=
            nameMatches.length;
        activeRoutineResolutionProfileCounters.maxCandidatesPerCall = Math.max(activeRoutineResolutionProfileCounters.maxCandidatesPerCall, nameMatches.length);
    }
    for (const nameMatch of nameMatches) {
        const { routine, nameStart, nameEnd, order, parameters, trailingNameSuffix } = nameMatch;
        if (!routine.isBooleanFunction) {
            continue;
        }
        const qualifier = findTrailingParentheticalQualifier(conditionSource, nameEnd, condition.end);
        const argumentsEnd = trimRoutineTrailingNameSuffix(conditionSource, nameEnd, qualifier?.start ?? condition.end, trailingNameSuffix);
        if (nameEnd < argumentsEnd &&
            !/\s/u.test(conditionSource[nameEnd] ?? '')) {
            continue;
        }
        const prefix = trimRange(conditionSource, condition.start, nameStart);
        const suffix = trimRange(conditionSource, nameEnd, argumentsEnd);
        if (parameters.length === 0) {
            if (['something', 'there'].includes(normalizeTypeName(conditionSource.slice(prefix.start, prefix.end))) &&
                suffix.start === suffix.end) {
                matches.push({
                    call: {
                        name: createTypeReference(source, { start: nameStart, end: nameEnd }),
                        arguments: [],
                        target: routine
                    },
                    distance: 0,
                    order,
                    nameStart
                });
            }
            continue;
        }
        let argumentsList = [prefix, suffix].filter(range => range.start < range.end);
        if (argumentsList.length < parameters.length &&
            prefix.start < prefix.end &&
            suffix.start < suffix.end &&
            parameters.length > 1) {
            const trailingArguments = splitRoutineArgumentsUsingParameterSeparators(conditionSource, suffix, parameters.slice(1), routine);
            const resolvedTrailingArguments = trailingArguments?.length === parameters.length - 1
                ? trailingArguments
                : splitRoutineArguments(conditionSource, suffix);
            if (resolvedTrailingArguments.length === parameters.length - 1) {
                argumentsList = [prefix, ...resolvedTrailingArguments];
            }
        }
        if (argumentsList.length < parameters.length &&
            suffix.start === suffix.end) {
            argumentsList = splitRoutineArgumentsUsingParameterSeparators(conditionSource, prefix, parameters, routine) ?? argumentsList;
        }
        if (argumentsList.length !== parameters.length) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByArgumentCount++;
            }
            continue;
        }
        argumentsList = argumentsList.map((argument, index) => findBooleanConditionArgumentStart(conditionSource, argument, parameters[index], caller, globalVariables, symbols, routines) ?? argument);
        const distances = [];
        let outOfRangeIntegerRange;
        const fieldAccesses = [];
        const variableAccesses = [];
        const computedFieldAccesses = [];
        for (let index = 0; index < argumentsList.length; index++) {
            const expressionType = resolveRoutineExpressionType(conditionSource, argumentsList[index], caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics);
            const actualType = resolveRoutineArgumentType(conditionSource, argumentsList[index], caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, (index === argumentsList.length - 1 &&
                nameMatch.implicitDefiniteArticle === true) ||
                hasContractedDefiniteArticleBefore(source, argumentsList[index].start, condition.start), diagnostics) ?? resolveIndefiniteTypeArgument(conditionSource, argumentsList[index], symbols);
            const distance = actualType
                ? getRoutineArgumentTypeDistance(actualType, parameters[index].type.name, symbols) ?? getLiteralRoutineArgumentTypeDistance(source, argumentsList[index], parameters[index].type.name, symbols)
                : undefined;
            let compatibleDistance = distance ?? (expressionType
                ? getRoutineExpressionTypeDistance(expressionType, parameters[index].type.name, symbols)
                : undefined);
            if (compatibleDistance === undefined) {
                const words = /\p{L}+/gu;
                words.lastIndex = argumentsList[index].start;
                let wordMatch;
                while ((wordMatch = words.exec(conditionSource)) &&
                    wordMatch.index < argumentsList[index].end) {
                    const expansion = routineContractions.get(wordMatch[0].toLowerCase())?.split(' ');
                    if (expansion?.length !== 2 ||
                        expansion[0] !== 'of' ||
                        !definiteArticles.has(expansion[1])) {
                        continue;
                    }
                    const parameterRange = trimRange(conditionSource, wordMatch.index + wordMatch[0].length, argumentsList[index].end);
                    if (parameterRange.start === parameterRange.end) {
                        continue;
                    }
                    const ownerType = resolveRoutineArgumentType(conditionSource, parameterRange, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, true, diagnostics);
                    const parameterDistance = ownerType
                        ? getRoutineArgumentTypeDistance(ownerType, parameters[index].type.name, symbols)
                        : undefined;
                    if (parameterDistance !== undefined) {
                        argumentsList[index] = parameterRange;
                        compatibleDistance = parameterDistance;
                        break;
                    }
                }
            }
            if (compatibleDistance === undefined) {
                const outOfRangeInteger = getOutOfRangeIntegerLiteralRange(conditionSource, argumentsList[index]);
                if (outOfRangeInteger &&
                    symbols.getBaseTypeDistance(parameters[index].type.name, 'number') !== undefined) {
                    outOfRangeIntegerRange ??= outOfRangeInteger;
                    distances.push(0);
                    continue;
                }
                break;
            }
            distances.push(compatibleDistance);
        }
        if (distances.length !== argumentsList.length) {
            continue;
        }
        if (outOfRangeIntegerRange) {
            outOfRangeIntegerMatches.push({
                range: outOfRangeIntegerRange,
                order,
                nameStart
            });
            continue;
        }
        matches.push({
            call: {
                name: createTypeReference(source, { start: nameStart, end: nameEnd }),
                arguments: argumentsList.map(range => createTypeReference(source, range)),
                fieldAccesses,
                variableAccesses,
                computedFieldAccesses,
                target: routine
            },
            distance: distances.reduce((total, distance) => total + distance, 0),
            order,
            nameStart
        });
    }
    const match = matches.sort((first, second) => first.distance - second.distance ||
        first.order - second.order ||
        first.nameStart - second.nameStart)[0];
    if (match) {
        return match;
    }
    const outOfRangeInteger = outOfRangeIntegerMatches.sort((first, second) => first.order - second.order ||
        first.nameStart - second.nameStart)[0]?.range;
    if (outOfRangeInteger) {
        return {
            diagnostic: {
                message: `Integer literal "${source.slice(outOfRangeInteger.start, outOfRangeInteger.end)}" is outside the supported signed 32-bit range.`,
                range: outOfRangeInteger
            }
        };
    }
}
function maskWordInRange(source, range, word) {
    const rangeText = source.slice(range.start, range.end);
    if (!rangeText.toLowerCase().includes(word)) {
        return source;
    }
    const characters = rangeText.split('');
    const words = /\p{L}+/gu;
    let match;
    while ((match = words.exec(rangeText))) {
        if (match[0].toLowerCase() !== word) {
            continue;
        }
        const previousCharacter = match.index > 0 ? rangeText[match.index - 1] : '';
        const wordEnd = match.index + match[0].length;
        const nextCharacter = wordEnd < rangeText.length ? rangeText[wordEnd] : '';
        if (isWordCharacter(previousCharacter) ||
            isIdentifierJoiner(previousCharacter) ||
            isWordCharacter(nextCharacter) ||
            isIdentifierJoiner(nextCharacter)) {
            continue;
        }
        for (let index = match.index; index < match.index + match[0].length; index++) {
            characters[index] = ' ';
        }
    }
    return source.slice(0, range.start) + characters.join('') + source.slice(range.end);
}
function maskBooleanConditionNegation(source, range, routines) {
    const rangeText = source.slice(range.start, range.end);
    const characters = rangeText.split('');
    const words = /\p{L}+/gu;
    let previousWord;
    let previousWordEnd = 0;
    const negationRanges = [];
    const quotedRanges = findQuotedRanges(source, range);
    let quotedRangeIndex = 0;
    let wordMatch;
    while ((wordMatch = words.exec(rangeText))) {
        const wordEnd = words.lastIndex;
        const wordStartInSource = range.start + wordMatch.index;
        const wordEndInSource = range.start + wordEnd;
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= wordStartInSource) {
            quotedRangeIndex++;
        }
        const isQuoted = quotedRanges[quotedRangeIndex] &&
            quotedRanges[quotedRangeIndex].start <= wordStartInSource &&
            quotedRanges[quotedRangeIndex].end > wordStartInSource;
        const previousCharacter = rangeText[wordMatch.index - 1] ?? '';
        const nextCharacter = rangeText[wordEnd] ?? '';
        if (wordMatch[0].toLowerCase() === 'not' &&
            previousWord &&
            !articles.has(previousWord) &&
            !isQuoted &&
            !isWordCharacter(previousCharacter) &&
            !isIdentifierJoiner(previousCharacter) &&
            !isWordCharacter(nextCharacter) &&
            !isIdentifierJoiner(nextCharacter) &&
            rangeText.slice(previousWordEnd, wordMatch.index).trim() === '') {
            negationRanges.push({
                start: wordStartInSource,
                end: wordEndInSource
            });
        }
        previousWord = wordMatch[0].toLowerCase();
        previousWordEnd = wordEnd;
    }
    if (negationRanges.length > 0) {
        const candidateCharacters = [...characters];
        for (const negationRange of negationRanges) {
            for (let index = negationRange.start - range.start; index < negationRange.end - range.start; index++) {
                candidateCharacters[index] = ' ';
            }
        }
        const candidateSource = source.slice(0, range.start) +
            candidateCharacters.join('') +
            source.slice(range.end);
        const booleanPredicateMatches = findRoutineNameMatches(candidateSource, range, routines, true).filter(match => match.routine.isBooleanFunction);
        for (const negationRange of negationRanges) {
            const belongsToBooleanPredicate = booleanPredicateMatches.some(match => match.nameStart < negationRange.start &&
                (match.nameEnd > negationRange.end ||
                    (match.parameters.length > 1 &&
                        match.nameEnd <= negationRange.start &&
                        candidateSource.slice(match.nameEnd, negationRange.start).trim() === '')));
            if (belongsToBooleanPredicate) {
                for (let index = negationRange.start - range.start; index < negationRange.end - range.start; index++) {
                    characters[index] = ' ';
                }
            }
        }
    }
    const maskedRangeText = characters.join('');
    const maskedCharacters = maskedRangeText.split('');
    const contractions = /[\p{L}]+(?:'[\p{L}]+)?/gu;
    let match;
    while ((match = contractions.exec(maskedRangeText))) {
        const expansion = routineContractions.get(match[0].toLowerCase());
        if (!expansion?.endsWith(' not')) {
            continue;
        }
        const positiveForm = expansion.slice(0, -4);
        for (let index = 0; index < match[0].length; index++) {
            maskedCharacters[match.index + index] = positiveForm[index] ?? ' ';
        }
    }
    return source.slice(0, range.start) +
        maskedCharacters.join('') +
        source.slice(range.end);
}
function parseRoutineAssignment(source, statement, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword || keyword.value.toLowerCase() !== 'put') {
        return undefined;
    }
    const destinationMarker = ['into', 'to', 'in', 'at', 'onto', 'on']
        .map(marker => findWordOutsideStrings(source, keyword.end, statement.end, marker))
        .filter((marker) => marker !== undefined)
        .sort((first, second) => first.start - second.start)[0];
    if (!destinationMarker) {
        return undefined;
    }
    const expressionRange = trimRange(source, keyword.end, destinationMarker.start);
    const targetRange = trimRange(source, destinationMarker.end, statement.end);
    const targetArticle = readWord(source, targetRange.start, targetRange.end);
    if (targetArticle && indefiniteArticles.has(targetArticle.value.toLowerCase())) {
        return undefined;
    }
    const expression = parseRoutineExpression(source, expressionRange, diagnostics);
    if (!expression || targetRange.start === targetRange.end) {
        return undefined;
    }
    return {
        target: createTypeReference(source, targetRange),
        expression,
        range: statement
    };
}
function parseRoutineOutput(source, statement, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword || keyword.value.toLowerCase() !== 'write') {
        return undefined;
    }
    const destinationMarker = findWordOutsideStrings(source, keyword.end, statement.end, 'into');
    if (!destinationMarker) {
        return undefined;
    }
    const expressionRange = trimRange(source, keyword.end, destinationMarker.start);
    const destinationRange = trimRange(source, destinationMarker.end, statement.end);
    const expression = parseRoutineExpression(source, expressionRange, diagnostics);
    if (!expression || destinationRange.start === destinationRange.end) {
        return undefined;
    }
    return {
        expression,
        destination: createTypeReference(source, destinationRange),
        range: statement
    };
}
function parseRoutineExpression(source, range, diagnostics) {
    if (!activeRoutineResolutionProfileCounters) {
        return parseRoutineExpressionCore(source, range, diagnostics);
    }
    return profileRoutineResolutionHelper('parseRoutineExpression', range, () => parseRoutineExpressionCore(source, range, diagnostics));
}
function parseRoutineExpressionCore(source, range, diagnostics) {
    const words = /\p{L}+/gu;
    words.lastIndex = range.start;
    const quotedRanges = findQuotedRanges(source, range);
    let quotedRangeIndex = 0;
    const operators = [];
    let match;
    while ((match = words.exec(source)) && match.index < range.end) {
        const wordStart = match.index;
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= wordStart) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange && wordStart >= quotedRange.start && wordStart < quotedRange.end) {
            words.lastIndex = quotedRange.end;
            continue;
        }
        const word = match[0].toLowerCase();
        if (!['plus', 'minus', 'times', 'divided', 'then'].includes(word)) {
            continue;
        }
        const wordEnd = match.index + match[0].length;
        const start = match.index > range.start ? source[match.index - 1] : '';
        const end = wordEnd < range.end ? source[wordEnd] : '';
        if (isWordCharacter(start) || isWordCharacter(end)) {
            continue;
        }
        if (word === 'divided' || word === 'divided') {
            const nextWord = readWord(source, wordEnd, range.end);
            const nextWordValue = nextWord?.value.toLowerCase();
            const contraction = nextWordValue
                ? routineContractions.get(nextWordValue)
                : undefined;
            const implicitDefiniteArticle = Boolean(contraction?.startsWith('by ') &&
                definiteArticles.has(contraction.slice('by '.length)));
            if (!nextWord ||
                nextWordValue !== 'by' &&
                    !implicitDefiniteArticle) {
                continue;
            }
            operators.push({
                operator: 'divided by',
                range: { start: match.index, end: nextWord.end },
                implicitDefiniteArticle
            });
            words.lastIndex = nextWord.end;
        }
        else if (word === 'then') {
            operators.push({
                operator: 'then',
                range: { start: match.index, end: wordEnd }
            });
        }
        else {
            operators.push({
                operator: word,
                range: { start: match.index, end: wordEnd }
            });
        }
    }
    quotedRangeIndex = 0;
    for (let index = range.start; index < range.end; index++) {
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange && index >= quotedRange.start && index < quotedRange.end) {
            index = quotedRange.end - 1;
            continue;
        }
        if (source[index] === '/' &&
            index > range.start &&
            index + 1 < range.end &&
            /\s/u.test(source[index - 1]) &&
            /\s/u.test(source[index + 1])) {
            operators.push({
                operator: '/',
                range: { start: index, end: index + 1 }
            });
        }
    }
    operators.sort((first, second) => first.range.start - second.range.start);
    if (operators.length === 0) {
        return parseSignedExpressionOperand(source, range);
    }
    const operands = [];
    let operandStart = range.start;
    for (const operator of operators) {
        const operandRange = trimRange(source, operandStart, operator.range.start);
        const operand = parseSignedExpressionOperand(source, operandRange);
        if (!operand) {
            diagnostics.push({
                message: `Expected an operand before "${operator.operator}".`,
                range: operator.range
            });
            return undefined;
        }
        operands.push(operand);
        operandStart = operator.range.end;
    }
    const finalOperandRange = trimRange(source, operandStart, range.end);
    const finalOperand = parseSignedExpressionOperand(source, finalOperandRange);
    if (!finalOperand) {
        diagnostics.push({
            message: `Expected an operand after "${operators[operators.length - 1].operator}".`,
            range: operators[operators.length - 1].range
        });
        return undefined;
    }
    operands.push(finalOperand);
    let expression = operands[0];
    for (let index = 0; index < operators.length; index++) {
        if (operators[index].implicitDefiniteArticle) {
            const rightOperand = operands[index + 1];
            if (rightOperand.kind === 'operand') {
                rightOperand.implicitDefiniteArticle = true;
            }
            else if (rightOperand.kind === 'unary' && rightOperand.operand.kind === 'operand') {
                rightOperand.operand.implicitDefiniteArticle = true;
            }
        }
        expression = {
            kind: 'binary',
            operator: operators[index].operator,
            operatorRange: operators[index].range,
            left: expression,
            right: operands[index + 1],
            range: { start: expression.range.start, end: operands[index + 1].range.end }
        };
    }
    return expression;
}
function parseSignedExpressionOperand(source, range) {
    const operandRange = trimRange(source, range.start, range.end);
    if (operandRange.start === operandRange.end) {
        return undefined;
    }
    const firstCharacter = source[operandRange.start];
    if (firstCharacter !== '+' && firstCharacter !== '-') {
        return {
            kind: 'operand',
            text: source.slice(operandRange.start, operandRange.end),
            range: operandRange
        };
    }
    const valueRange = trimRange(source, operandRange.start + 1, operandRange.end);
    if (valueRange.start === valueRange.end) {
        return undefined;
    }
    const operand = {
        kind: 'operand',
        text: source.slice(valueRange.start, valueRange.end),
        range: valueRange
    };
    return {
        kind: 'unary',
        operator: firstCharacter,
        operatorRange: { start: operandRange.start, end: operandRange.start + 1 },
        operand,
        range: operandRange
    };
}
function validatePreserveStatement(source, statement, routine, globalVariables, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword || keyword.value.toLowerCase() !== 'privatize') {
        return false;
    }
    const argumentRange = trimRange(source, keyword.end, statement.end);
    const article = readWord(source, argumentRange.start, argumentRange.end);
    const parameterNameRange = article &&
        definiteArticles.has(article.value.toLowerCase())
        ? trimRange(source, article.end, argumentRange.end)
        : argumentRange;
    const variableName = normalizeTypeName(source.slice(parameterNameRange.start, parameterNameRange.end));
    const hasDefiniteArticle = article !== undefined &&
        definiteArticles.has(article.value.toLowerCase());
    const localVariable = hasDefiniteArticle
        ? findRoutineVariable(routine, variableName)
        : undefined;
    const globalVariable = hasDefiniteArticle && !localVariable
        ? findGlobalVariable(globalVariables, variableName)
        : undefined;
    const variable = localVariable ?? (globalVariable?.typeName
        ? {
            name: globalVariable.declaration.name,
            type: createSyntheticTypeReference(globalVariable.typeName, parameterNameRange)
        }
        : undefined);
    if (!variable) {
        diagnostics.push({
            message: '"Preserve" must be followed by a definite article and the name of a variable.',
            range: argumentRange.start < argumentRange.end ? argumentRange : keyword
        });
        return true;
    }
    if (!routine.preservedParameters.some(preserved => preserved.parameter.name.normalizedName === variable.name.normalizedName)) {
        routine.preservedParameters.push({
            parameter: variable,
            copyName: variable.name.name,
            originalName: `original ${variable.name.name}`,
            copyRange: parameterNameRange,
            scope: localVariable ? routine.range.start : undefined,
            range: statement
        });
    }
    return true;
}
function validateSayStatement(source, statement, caller, globalVariables, returnStatement, diagnostics) {
    const keyword = findWord(source, statement.start, statement.end, 'say');
    if (!keyword) {
        return false;
    }
    const valueRange = trimRange(source, keyword.end, statement.end);
    if (!caller.isBooleanFunction) { /*
      diagnostics.push({
        message: '"Say" can only be used in a boolean function.',
        range: keyword
      });*/
        return true;
    }
    const value = normalizeTypeName(source.slice(valueRange.start, valueRange.end));
    if (value === 'yes' || value === 'no') {
        return true;
    }
    const article = readWord(source, valueRange.start, valueRange.end);
    const variableRange = article &&
        definiteArticles.has(article.value.toLowerCase())
        ? trimRange(source, article.end, valueRange.end)
        : valueRange;
    const variableName = normalizeTypeName(source.slice(variableRange.start, variableRange.end));
    const localVariable = findRoutineVariable(caller, variableName);
    const globalVariable = localVariable
        ? undefined
        : findGlobalVariable(globalVariables, variableName);
    const variableType = localVariable?.type ?? (globalVariable?.typeName
        ? createSyntheticTypeReference(globalVariable.typeName, variableRange)
        : undefined);
    if (variableType?.normalizedName === 'flag' && returnStatement) {
        returnStatement.variableAccesses = [{
                reference: createTypeReference(source, variableRange),
                type: variableType,
                scope: localVariable ? caller.range.start : undefined
            }];
        return true;
    }
    diagnostics.push({
        message: '"Say" requires the boolean literal "yes" or "no".',
        range: valueRange.start < valueRange.end ? valueRange : keyword
    });
    return false;
}
function validateReturnStatement(source, statement, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword || keyword.value.toLowerCase() !== 'exit') {
        return false;
    }
    const valueRange = trimRange(source, keyword.end, statement.end);
    if (valueRange.start < valueRange.end) {
        diagnostics.push({
            message: '"Exit" does not accept a value or variable.',
            range: valueRange
        });
    }
    return true;
}
function parseLoopInstruction(source, statement, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword) {
        return undefined;
    }
    const instructionKinds = new Map([
        ['loop', 'loop'],
        ['break', 'break'],
        ['repeat', 'repeat']
    ]);
    const kind = instructionKinds.get(keyword.value.toLowerCase());
    if (!kind) {
        return undefined;
    }
    const valueRange = trimRange(source, keyword.end, statement.end);
    if (valueRange.start < valueRange.end) {
        diagnostics.push({
            message: `"${keyword.value}" does not accept an argument.`,
            range: valueRange
        });
    }
    return { kind, range: statement };
}
function parseDecodeStatement(source, statement, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!isIntelInstruction(source, statement)) {
        return undefined;
    }
    if (!keyword) {
        return undefined;
    }
    const valueRange = trimRange(source, keyword.end, statement.end);
    if (valueRange.start < valueRange.end && /^\$[a-f\d]+$/iu.test(source.slice(valueRange.start, valueRange.end))) {
        return {
            kind: 'intel',
            range: statement,
            literal: {
                kind: 'hexadecimal',
                text: source.slice(valueRange.start, valueRange.end),
                range: valueRange
            },
            isValid: true
        };
    }
    diagnostics.push({
        message: 'Expected a hexadecimal literal after "Intel".',
        range: valueRange.start < valueRange.end
            ? valueRange
            : { start: keyword.start, end: keyword.end }
    });
    return {
        kind: 'intel',
        range: statement,
        isValid: false
    };
}
function isIntelInstruction(source, statement) {
    const keyword = readWord(source, statement.start, statement.end);
    return keyword?.value.toLowerCase() === 'intel';
}
function parsePushStatement(source, statement, caller, routines, globalVariables, symbols, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword || keyword.value.toLowerCase() !== 'push') {
        return undefined;
    }
    const valueRange = trimRange(source, keyword.end, statement.end);
    const literal = parseGlobalVariableLiteral(source, valueRange);
    if (literal && literal.kind !== 'string') {
        return {
            kind: 'push',
            range: statement,
            literal,
            isValid: true
        };
    }
    const article = readWord(source, valueRange.start, valueRange.end);
    if (article && definiteArticles.has(article.value.toLowerCase())) {
        const variableNameRange = trimRange(source, article.end, valueRange.end);
        const variableAccesses = [];
        const variableType = resolveRoutineArgumentType(source, valueRange, caller, globalVariables, symbols, [], routines, [], variableAccesses);
        if (!variableType) {
            diagnostics.push({
                message: `Unknown variable "${source.slice(variableNameRange.start, variableNameRange.end)}" after "Push".`,
                range: variableNameRange.start < variableNameRange.end
                    ? variableNameRange
                    : { start: keyword.start, end: keyword.end }
            });
            return {
                kind: 'push',
                range: statement,
                isValid: false
            };
        }
        if (isPushableNumericType(variableType.name, symbols)) {
            return {
                kind: 'push',
                range: statement,
                variableAccesses,
                isValid: true
            };
        }
        diagnostics.push({
            message: '"Push" only accepts variables of type "byte", "word", or "número".',
            range: valueRange
        });
        return {
            kind: 'push',
            range: statement,
            variableAccesses,
            isValid: false
        };
    }
    diagnostics.push({
        message: 'Expected a numeric literal or a definite-article variable after "Push".',
        range: valueRange.start < valueRange.end
            ? valueRange
            : { start: keyword.start, end: keyword.end }
    });
    return {
        kind: 'push',
        range: statement,
        isValid: false
    };
}
function validateMemoryAllocationStatement(source, statement, routine, globalVariables, symbols, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (keyword?.value.toLowerCase() !== 'allocate') {
        return false;
    }
    const instructionTail = trimRange(source, keyword.end, statement.end);
    const prefix = /^memory\s+for\b/iu.exec(source.slice(instructionTail.start, instructionTail.end));
    const targetStart = prefix
        ? skipWhitespace(source, instructionTail.start + prefix[0].length, instructionTail.end)
        : instructionTail.end;
    const article = readWord(source, targetStart, instructionTail.end);
    if (!prefix ||
        !article ||
        ![...indefiniteArticles, ...definiteArticles].includes(article.value.toLowerCase())) {
        diagnostics.push({
            message: '"Allocate memory for" requires an article and a list variable or type.',
            range: instructionTail.start < instructionTail.end
                ? instructionTail
                : { start: keyword.start, end: keyword.end }
        });
        return true;
    }
    const targetRange = trimRange(source, article.end, instructionTail.end);
    const targetName = normalizeTypeName(source.slice(targetRange.start, targetRange.end));
    const localVariable = findRoutineVariable(routine, targetName);
    const globalVariable = findGlobalVariable(globalVariables, targetName);
    const isIndefiniteArticle = indefiniteArticles.has(article.value.toLowerCase());
    const declaredType = isIndefiniteArticle && !localVariable
        ? symbols.lookup(source.slice(targetRange.start, targetRange.end))
        : undefined;
    let type;
    let variableAccess;
    if (declaredType) {
        type = createSyntheticTypeReference(declaredType.name, targetRange);
        const allocatedVariable = {
            name: createTypeReference(source, targetRange),
            type,
            range: statement
        };
        routine.localVariables.push(allocatedVariable);
        variableAccess = {
            reference: allocatedVariable.name,
            type,
            scope: routine.range.start
        };
    }
    else if (localVariable) {
        type = localVariable.type;
        variableAccess = {
            reference: createTypeReference(source, targetRange),
            type,
            scope: routine.range.start
        };
    }
    else if (globalVariable?.typeName) {
        type = createSyntheticTypeReference(globalVariable.typeName, targetRange);
        variableAccess = {
            reference: createTypeReference(source, targetRange),
            type
        };
    }
    else if (symbols.lookup(source.slice(targetRange.start, targetRange.end))) {
        type = createTypeReference(source, targetRange);
    }
    if (!type) {
        diagnostics.push({
            message: `Unknown variable or type "${source.slice(targetRange.start, targetRange.end)}" after "Allocate memory for".`,
            range: targetRange.start < targetRange.end
                ? targetRange
                : { start: keyword.start, end: keyword.end }
        });
        return true;
    }
    if (symbols.getBaseTypeDistance(type.name, 'pointer') === undefined &&
        !isListType(type.name, symbols)) {
        diagnostics.push({
            message: '"Allocate memory for" only accepts variables and types based on "pointer", "thing", or "things".',
            range: targetRange
        });
        return true;
    }
    routine.memoryAllocations.push({
        type,
        variableAccess,
        range: statement
    });
    return true;
}
function validateMemoryDeallocationStatement(source, statement, routine, routines, globalVariables, symbols) {
    const keyword = readWord(source, statement.start, statement.end);
    const keywordName = keyword?.value.toLowerCase();
    if (keywordName !== 'destroy' && keywordName !== 'deallocate' && keywordName !== 'unassign') {
        return false;
    }
    if (!keyword) {
        return false;
    }
    const targetRange = trimRange(source, keyword.end, statement.end);
    const article = readWord(source, targetRange.start, targetRange.end);
    if (!article) {
        return false;
    }
    const articleWord = article.value.toLowerCase();
    if (!definiteArticles.has(articleWord)) {
        return false;
    }
    const fieldAccesses = [];
    const computedFieldAccesses = [];
    const variableAccesses = [];
    const type = resolveRoutineArgumentType(source, targetRange, routine, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses);
    if (!type ||
        symbols.getBaseTypeDistance(type.name, 'pointer') === undefined &&
            !isListType(type.name, symbols)) {
        return false;
    }
    routine.memoryDeallocations.push({
        type,
        variableAccess: variableAccesses[0],
        fieldAccesses,
        range: statement
    });
    routine.computedFieldAccesses.push(...computedFieldAccesses);
    return true;
}
function isListType(name, symbols) {
    return symbols.getBaseTypeDistance(name, 'thing') !== undefined ||
        symbols.getBaseTypeDistance(name, 'things') !== undefined;
}
function validateRoutineAddressStatement(source, statement, caller, routines, globalVariables, symbols, diagnostics, cacheRoutineArgumentTypes = true) {
    const keyword = readWord(source, statement.start, statement.end);
    const instruction = keyword?.value.toLowerCase();
    if (!keyword || !instruction || !['point'].includes(instruction)) {
        return false;
    }
    const typeArticle = readWord(source, keyword.end, statement.end);
    if (!typeArticle ||
        !articles.has(typeArticle.value.toLowerCase())) {
        diagnostics.push({
            message: `"${keyword.value}" requires an article and a pointer type before "to routine".`,
            range: { start: keyword.start, end: statement.end }
        });
        return true;
    }
    let markerStart = -1;
    let markerEnd = -1;
    let type;
    const fieldAccesses = [];
    const variableAccesses = [];
    const computedFieldAccesses = [];
    let searchStart = typeArticle.end;
    while (searchStart < statement.end) {
        const preposition = findWord(source, searchStart, statement.end, 'to');
        if (!preposition) {
            break;
        }
        const routineWord = readWord(source, preposition.end, statement.end);
        if (routineWord?.value.toLowerCase() === 'routine') {
            const candidateRange = trimRange(source, typeArticle.end, preposition.start);
            const candidateType = symbols.lookup(source.slice(candidateRange.start, candidateRange.end))
                ? createTypeReference(source, candidateRange)
                : resolveRoutineArgumentType(source, trimRange(source, typeArticle.start, preposition.start), caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, false, diagnostics);
            if (candidateType) {
                markerStart = preposition.start;
                markerEnd = routineWord.end;
                type = candidateType;
                break;
            }
        }
        searchStart = preposition.end;
    }
    if (!type || markerStart === -1) {
        diagnostics.push({
            message: `"${keyword.value}" requires a known pointer type followed by "to routine".`,
            range: { start: typeArticle.end, end: statement.end }
        });
        return true;
    }
    if (symbols.getBaseTypeDistance(type.name, 'pointer') === undefined) {
        diagnostics.push({
            message: `"${keyword.value}" only accepts types based on "pointer".`,
            range: type.range
        });
    }
    const routineRange = trimRange(source, markerEnd, statement.end);
    const routineNameMatches = {
        matches: []
    };
    const call = resolveRoutineCall(source, routineRange, routines, caller, globalVariables, symbols, diagnostics, routineNameMatches, cacheRoutineArgumentTypes);
    if (!call?.target) {
        if (routineNameMatches.matches.length === 0) {
            diagnostics.push({
                message: `No routine found for address reference "${source.slice(routineRange.start, routineRange.end)}".`,
                range: routineRange
            });
        }
        else {
            diagnostics.push({
                message: `No compatible routine found for "${source.slice(routineRange.start, routineRange.end)}".`,
                range: routineRange
            });
        }
        return true;
    }
    if (!call.target.isCompatible) {
        diagnostics.push({
            message: `Routine "${source.slice(routineRange.start, routineRange.end)}" must be declared with "compatibly" to provide its address.`,
            range: routineRange
        });
        return true;
    }
    const addressCall = {
        ...call,
        addressType: type,
        fieldAccesses: [...fieldAccesses, ...(call.fieldAccesses ?? [])],
        variableAccesses: [...variableAccesses, ...(call.variableAccesses ?? [])],
        computedFieldAccesses: [
            ...computedFieldAccesses,
            ...(call.computedFieldAccesses ?? [])
        ]
    };
    caller.calls.push(addressCall);
    if (addressCall.localVariables) {
        caller.localVariables.push(...addressCall.localVariables);
    }
    caller.computedFieldAccesses.push(...computedFieldAccesses);
    return true;
}
function isPushableNumericType(typeName, symbols) {
    return ['byte', 'word', 'number'].some(baseType => symbols.getBaseTypeDistance(typeName, baseType) !== undefined);
}
function parseRoutineProcess(source, statement, caller, routines, globalVariables, symbols, diagnostics) {
    const keyword = readWord(source, statement.start, statement.end);
    if (!keyword) {
        return undefined;
    }
    const returnMarker = findWordOutsideStrings(source, keyword.end, statement.end, 'returning');
    const invocationEnd = returnMarker?.start ?? statement.end;
    const withMarker = findWordOutsideStrings(source, keyword.end, invocationEnd, 'with');
    const targetRange = trimRange(source, keyword.end, withMarker?.start ?? invocationEnd);
    const fieldAccesses = [];
    const variableAccesses = [];
    const computedFieldAccesses = [];
    let kind;
    let target;
    let library;
    let functionName;
    const quotedRanges = findQuotedRanges(source, targetRange);
    if (quotedRanges.length > 0) {
        const first = quotedRanges[0];
        const second = quotedRanges[1];
        const isExternalTarget = first.start === targetRange.start &&
            second !== undefined &&
            trimRange(source, first.end, second.start).start ===
                trimRange(source, first.end, second.start).end &&
            trimRange(source, second.end, targetRange.end).start ===
                trimRange(source, second.end, targetRange.end).end &&
            isValidStringLiteral(source.slice(first.start, first.end)) &&
            isValidStringLiteral(source.slice(second.start, second.end));
        if (!isExternalTarget) {
            diagnostics.push({
                message: '"Call" external calls require a library name and function name as string literals.',
                range: targetRange
            });
            return undefined;
        }
        kind = 'external';
        library = source.slice(first.start + 1, first.end - 1).replace(/""/gu, '"');
        functionName = source.slice(second.start + 1, second.end - 1).replace(/""/gu, '"');
    }
    else {
        kind = 'internal';
        const article = readWord(source, targetRange.start, targetRange.end);
        if (!article || !definiteArticles.has(article.value.toLowerCase())) {
            diagnostics.push({
                message: '"Call" statements require a definite article and a function identifier.',
                range: targetRange.start < targetRange.end
                    ? targetRange
                    : { start: keyword.start, end: keyword.end }
            });
            return undefined;
        }
        target = createTypeReference(source, targetRange);
        if (!resolveRoutineArgumentType(source, targetRange, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses)) {
            diagnostics.push({
                message: `Unknown function pointer "${source.slice(targetRange.start, targetRange.end)}".`,
                range: targetRange
            });
            return undefined;
        }
    }
    const argumentsList = [];
    const argumentTypes = [];
    if (withMarker) {
        const argumentsRange = trimRange(source, withMarker.end, invocationEnd);
        argumentsList.push(...splitProcessArguments(source, argumentsRange));
        if (argumentsList.length === 0) {
            diagnostics.push({
                message: '"Call" requires at least one argument after "com".',
                range: { start: withMarker.start, end: withMarker.end }
            });
            return undefined;
        }
    }
    for (const argument of argumentsList) {
        const literal = parseGlobalVariableLiteral(source, argument);
        if (literal) {
            argumentTypes.push(createSyntheticTypeReference(literal.kind === 'null'
                ? 'nil'
                : inferGlobalVariableTypeName(literal) ?? 'nil', argument));
            continue;
        }
        const addressVariable = parseImplicitProcessAddressVariable(source, argument, symbols);
        if (addressVariable &&
            !findRoutineVariableExact(caller, addressVariable.name.normalizedName)) {
            caller.localVariables.push(addressVariable);
        }
        const outputVariable = parseProcessAddressOutput(source, argument, symbols, diagnostics);
        if (outputVariable) {
            caller.localVariables.push(outputVariable.variable);
            argumentTypes.push(outputVariable.argumentType);
            continue;
        }
        const expression = parseRoutineExpression(source, argument, []);
        if (expression && expression.kind !== 'operand') {
            const expressionType = resolveRoutineExpressionType(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses);
            if (!expressionType) {
                diagnostics.push({
                    message: `Unknown variable or field "${source.slice(argument.start, argument.end)}" passed to "Call".`,
                    range: argument
                });
                return undefined;
            }
            argumentTypes.push(expressionType);
            continue;
        }
        const scalarLiteralType = resolveScalarLiteralType(source, argument, symbols);
        if (scalarLiteralType) {
            argumentTypes.push(scalarLiteralType);
            continue;
        }
        const typeOperatorArgument = resolveTypeOperatorArgument(source, argument, symbols);
        if (typeOperatorArgument &&
            (typeOperatorArgument.isNumericLiteral ||
                symbols.lookup(typeOperatorArgument.operandType.name)?.isScalar)) {
            argumentTypes.push(typeOperatorArgument.valueType);
            continue;
        }
        if (isLiteralStructureAccess(source, argument)) {
            const argumentType = resolveRoutineArgumentType(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, false, diagnostics);
            if (!argumentType) {
                diagnostics.push({
                    message: `Unknown variable or field "${source.slice(argument.start, argument.end)}" passed to "Call".`,
                    range: argument
                });
                return undefined;
            }
            argumentTypes.push(argumentType);
            continue;
        }
        const article = readWord(source, argument.start, argument.end);
        if (!article || !articles.has(article.value.toLowerCase())) {
            diagnostics.push({
                message: '"Call" arguments must be literals or variables introduced by an article.',
                range: argument
            });
            return undefined;
        }
        const argumentType = resolveRoutineArgumentType(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, false, diagnostics);
        if (!argumentType) {
            diagnostics.push({
                message: `Unknown variable or field "${source.slice(argument.start, argument.end)}" passed to "Call".`,
                range: argument
            });
            return undefined;
        }
        argumentTypes.push(argumentType);
    }
    const parsedReturn = returnMarker
        ? parseProcessReturnVariable(source, returnMarker.end, statement.end, caller, globalVariables, symbols, fieldAccesses, variableAccesses, computedFieldAccesses, routines, diagnostics)
        : undefined;
    if (returnMarker && !parsedReturn) {
        return undefined;
    }
    return {
        kind,
        target,
        library,
        functionName,
        arguments: argumentsList.map(argument => createTypeReference(source, argument)),
        argumentTypes,
        fieldAccesses,
        variableAccesses,
        computedFieldAccesses,
        returnVariable: parsedReturn?.variable,
        returnVariableIsReference: parsedReturn?.isReference,
        range: statement
    };
}
function splitProcessArguments(source, range) {
    const argumentsList = [];
    const quotedRanges = findQuotedRanges(source, range);
    const words = /\p{L}+/gu;
    words.lastIndex = range.start;
    let argumentStart = range.start;
    let match;
    while ((match = words.exec(source)) && match.index < range.end) {
        if (quotedRanges.some(quoted => match.index >= quoted.start && match.index < quoted.end)) {
            continue;
        }
        const wordEnd = match.index + match[0].length;
        if (match[0].toLowerCase() !== 'and' ||
            isWordCharacter(match.index > range.start ? source[match.index - 1] : '') ||
            isIdentifierJoiner(match.index > range.start ? source[match.index - 1] : '') ||
            isWordCharacter(wordEnd < range.end ? source[wordEnd] : '') ||
            isIdentifierJoiner(wordEnd < range.end ? source[wordEnd] : '')) {
            continue;
        }
        const argument = trimRange(source, argumentStart, match.index);
        if (argument.start === argument.end) {
            return [];
        }
        argumentsList.push(argument);
        argumentStart = wordEnd;
    }
    const finalArgument = trimRange(source, argumentStart, range.end);
    if (finalArgument.start === finalArgument.end) {
        return [];
    }
    argumentsList.push(finalArgument);
    return argumentsList;
}
function parseImplicitProcessAddressVariable(source, argument, symbols) {
    const article = readWord(source, argument.start, argument.end);
    if (!article || !indefiniteArticles.has(article.value.toLowerCase())) {
        return undefined;
    }
    const possessiveMarker = findStructureAccessMarkers(source, argument).find(marker => isPossessiveStructureAccessMarker(source.slice(marker.start, marker.end)));
    if (!possessiveMarker) {
        return undefined;
    }
    const operator = readWord(source, possessiveMarker.end, argument.end);
    if (!operator ||
        operator.value.toLowerCase() !== 'whereabouts' ||
        trimRange(source, operator.end, argument.end).start !== argument.end) {
        return undefined;
    }
    return parseLocalVariableDeclaration(source, trimRange(source, argument.start, possessiveMarker.start), symbols);
}
function parseProcessAddressOutput(source, argument, symbols, diagnostics) {
    const outerArticle = readWord(source, argument.start, argument.end);
    if (!outerArticle ||
        !definiteArticles.has(outerArticle.value.toLowerCase())) {
        return undefined;
    }
    const operator = readWord(source, outerArticle.end, argument.end);
    if (!operator ||
        operator.value.toLowerCase() !== 'whereabouts') {
        return undefined;
    }
    const sourceAfterOperator = skipWhitespace(source, operator.end, argument.end);
    const contraction = readWord(source, sourceAfterOperator, argument.end);
    const expansion = contraction
        ? routineContractions.get(contraction.value.toLowerCase())
        : undefined;
    let typeArticle;
    if (expansion?.startsWith('of ')) {
        const expandedArticle = expansion.slice(3);
        if (!indefiniteArticles.has(expandedArticle)) {
            return undefined;
        }
        typeArticle = { start: contraction.start, end: contraction.end, value: expandedArticle };
    }
    else {
        const preposition = readWord(source, sourceAfterOperator, argument.end);
        if (!preposition || preposition.value.toLowerCase() !== 'of') {
            return undefined;
        }
        typeArticle = readWord(source, preposition.end, argument.end);
        if (!typeArticle || !indefiniteArticles.has(typeArticle.value.toLowerCase())) {
            return undefined;
        }
    }
    const markers = findAnyWord(source, typeArticle.end, argument.end, localVariableNameMarkers);
    const typeRange = trimRange(source, typeArticle.end, markers?.start ?? argument.end);
    const type = findTypeSuffix(source, typeRange, symbols);
    if (!type) {
        diagnostics.push({
            message: `Unknown "Call" output type "${source.slice(typeRange.start, typeRange.end)}".`,
            range: typeRange
        });
        return undefined;
    }
    const nameRange = markers
        ? trimRange(source, markers.end, argument.end)
        : typeRange;
    if (nameRange.start === nameRange.end) {
        diagnostics.push({
            message: 'A variable name is required after the type in a "Call" address argument.',
            range: markers ?? typeRange
        });
        return undefined;
    }
    return {
        variable: {
            name: createTypeReference(source, nameRange),
            type,
            range: argument,
            implicit: !markers
        },
        argumentType: resolveTypeOperator('whereabouts', type, symbols) ??
            createSyntheticTypeReference('pointer', type.range)
    };
}
function parseProcessReturnVariable(source, start, end, caller, globalVariables, symbols, fieldAccesses, variableAccesses, computedFieldAccesses, routines, diagnostics) {
    const valueRange = trimRange(source, start, end);
    const article = readWord(source, valueRange.start, valueRange.end);
    if (!article) {
        diagnostics.push({
            message: '"Call" return values require a variable or an indefinite article and a return type.',
            range: valueRange
        });
        return undefined;
    }
    const articleWord = article.value.toLowerCase();
    if (definiteArticles.has(articleWord)) {
        const type = resolveRoutineArgumentType(source, valueRange, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses);
        if (!type) {
            diagnostics.push({
                message: `Unknown variable or field "${source.slice(valueRange.start, valueRange.end)}" in "Call" return clause.`,
                range: valueRange
            });
            return undefined;
        }
        return {
            variable: {
                name: createTypeReference(source, trimRange(source, article.end, valueRange.end)),
                type,
                range: valueRange
            },
            isReference: true
        };
    }
    if (!indefiniteArticles.has(articleWord)) {
        diagnostics.push({
            message: '"Call" return values require a variable or an indefinite article and a return type.',
            range: valueRange
        });
        return undefined;
    }
    const possessiveMarker = findStructureAccessMarkers(source, valueRange).find(marker => /^['’]s$/iu.test(source.slice(marker.start, marker.end)));
    if (possessiveMarker) {
        const ownerRange = trimRange(source, valueRange.start, possessiveMarker.start);
        const variable = parseLocalVariableDeclaration(source, ownerRange, symbols);
        const fieldType = resolveStructureFieldAccess(source, valueRange, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics);
        if (!variable || !fieldType) {
            diagnostics.push({
                message: `Unknown "Call" return type "${source.slice(valueRange.start, valueRange.end)}".`,
                range: valueRange
            });
            return undefined;
        }
        return { variable, isReference: false };
    }
    const markers = new Set([
        'called'
    ]);
    const marker = findAnyWord(source, article.end, end, markers);
    const typeRange = trimRange(source, article.end, marker?.start ?? end);
    const words = [...source.slice(typeRange.start, typeRange.end).matchAll(/\S+/gu)];
    let type;
    for (let firstWord = 0; firstWord < words.length; firstWord++) {
        const candidate = words.slice(firstWord).map(word => word[0]).join(' ');
        if (!symbols.lookup(candidate)) {
            continue;
        }
        type = createTypeReference(source, {
            start: typeRange.start + words[firstWord].index,
            end: typeRange.end
        });
        break;
    }
    if (!type) {
        diagnostics.push({
            message: `Unknown "Call" return type "${source.slice(typeRange.start, typeRange.end)}".`,
            range: typeRange
        });
        return undefined;
    }
    const nameRange = marker
        ? trimRange(source, marker.end, end)
        : typeRange;
    if (nameRange.start === nameRange.end) {
        diagnostics.push({
            message: 'A variable name is required after "called" in a "Call" return clause.',
            range: marker ?? typeRange
        });
        return undefined;
    }
    return {
        variable: {
            name: createTypeReference(source, nameRange),
            type,
            range: valueRange
        },
        isReference: false
    };
}
function resolveExpressionFieldAccesses(source, expression, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses = [], variableAccesses = []) {
    if (expression.kind === 'binary') {
        resolveExpressionFieldAccesses(source, expression.left, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses, variableAccesses);
        resolveExpressionFieldAccesses(source, expression.right, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses, variableAccesses);
        return;
    }
    if (expression.kind === 'unary') {
        resolveExpressionFieldAccesses(source, expression.operand, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses, variableAccesses);
        return;
    }
    resolveFieldAccessRange(source, expression.range, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses, variableAccesses, expression.implicitDefiniteArticle);
}
function resolveFieldAccessRange(source, range, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses = [], variableAccesses = [], implicitDefiniteArticle = false) {
    const hasStructureAccess = findStructureAccessMarkers(source, range).length > 0;
    const expression = parseRoutineExpression(source, range, []);
    if (expression && expression.kind !== 'operand') {
        resolveExpressionFieldAccesses(source, expression, caller, routines, globalVariables, symbols, diagnostics, fieldAccesses, variableAccesses);
        return;
    }
    const computedFieldAccesses = [];
    const resolvedType = resolveRoutineArgumentType(source, range, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle);
    if (!resolvedType) {
        const hasAmbiguousFieldAccess = diagnostics.some(diagnostic => diagnostic.message.startsWith('Ambiguous structure field access') &&
            diagnostic.range.start >= range.start &&
            diagnostic.range.end <= range.end);
        if (hasStructureAccess && !hasAmbiguousFieldAccess) {
            diagnostics.push({
                message: `Unknown structure field access "${source.slice(range.start, range.end)}".`,
                range
            });
        }
        return;
    }
    caller.computedFieldAccesses.push(...computedFieldAccesses);
}
function resolveRoutineCall(source, statementRange, routines, caller, globalVariables, symbols, diagnostics, nameMatchResult, cacheRoutineArgumentTypes = true) {
    const previousCaches = activeRoutineCallResolutionCaches;
    activeRoutineCallResolutionCaches = {
        articleBeforeScalarLiteralByRange: new Map()
    };
    if (!activeRoutineResolutionProfileCounters) {
        try {
            return resolveRoutineCallCore(source, statementRange, routines, caller, globalVariables, symbols, diagnostics, nameMatchResult, cacheRoutineArgumentTypes);
        }
        finally {
            activeRoutineCallResolutionCaches = previousCaches;
        }
    }
    const profileCounters = activeRoutineResolutionProfileCounters;
    const callProfile = createRoutineCallResolutionProfileCounters(statementRange);
    const previousCallProfile = profileCounters.currentCall;
    const startedAt = node_perf_hooks_1.performance.now();
    profileCounters.currentCall = callProfile;
    try {
        const call = profileRoutineResolutionHelper('resolveRoutineCall', statementRange, () => resolveRoutineCallCore(source, statementRange, routines, caller, globalVariables, symbols, diagnostics, nameMatchResult, cacheRoutineArgumentTypes));
        callProfile.resolved = call !== undefined;
        return call;
    }
    finally {
        callProfile.durationMs = node_perf_hooks_1.performance.now() - startedAt;
        profileCounters.currentCall = previousCallProfile;
        activeRoutineCallResolutionCaches = previousCaches;
        recordSlowRoutineCall(profileCounters, callProfile);
    }
}
function resolveRoutineCallCore(source, statementRange, routines, caller, globalVariables, symbols, diagnostics, nameMatchResult, cacheRoutineArgumentTypes = true) {
    const statementQualifier = findTrailingParentheticalQualifier(source, statementRange.start, statementRange.end);
    const statementEnd = statementQualifier?.start ?? statementRange.end;
    const statement = normalizeRoutineName(source.slice(statementRange.start, statementEnd));
    const routineNameIndex = getRoutineNameIndex(routines);
    const exactMatch = routineNameIndex.byNormalizedName.get(statement)?.find(candidate => candidate.parameters.length === 0 &&
        candidate.name.qualifier === statementQualifier?.text);
    if (exactMatch) {
        if (activeRoutineResolutionProfileCounters?.currentCall) {
            activeRoutineResolutionProfileCounters.currentCall.candidatesExamined = 1;
        }
        return {
            name: createTypeReference(source, statementRange),
            qualifierRange: statementQualifier
                ? { start: statementQualifier.start, end: statementRange.end }
                : undefined,
            arguments: [],
            target: exactMatch.routine
        };
    }
    const matchingCalls = [];
    const parsedArgumentsByNameEnd = new Map();
    const returnMarkersByNameEnd = new Map();
    const parameterSeparatedArgumentsByRange = new Map();
    const expressionByRange = new Map();
    const argumentTypeResolutionCache = cacheRoutineArgumentTypes
        ? new Map()
        : undefined;
    const nameMatches = findRoutineNameMatches(source, statementRange, routines)
        .map(nameMatch => ({
        ...nameMatch,
        trailingNameSuffixMatchLength: getRoutineTrailingNameSuffixMatchLength(source, statementRange, nameMatch)
    }));
    const hasDifferentNameEnds = nameMatches.some(match => match.nameEnd !== nameMatches[0]?.nameEnd);
    const candidatesBySpecificity = preferMostSpecificRoutineCandidates &&
        (hasDifferentNameEnds ||
            nameMatches.some(match => match.trailingNameSuffixMatchLength))
        ? nameMatches
            .map((match, originalIndex) => ({ match, originalIndex }))
            .sort((first, second) => second.match.nameEnd - first.match.nameEnd ||
            second.match.trailingNameSuffixMatchLength -
                first.match.trailingNameSuffixMatchLength ||
            first.originalIndex - second.originalIndex)
            .map(({ match }) => match)
        : nameMatches;
    const compatibleCandidateMatches = preferMostSpecificRoutineCandidates
        ? candidatesBySpecificity.filter(nameMatch => {
            if (!isIncompatibleSingleLiteralRoutineCandidate(source, statementRange, nameMatch, caller, globalVariables, symbols)) {
                return true;
            }
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByTypeCompatibility++;
            }
            return false;
        })
        : candidatesBySpecificity;
    const orderedCandidateMatches = preferMostSpecificRoutineCandidates
        ? orderRoutineNameMatchesByParameterSpecificity(compatibleCandidateMatches, symbols)
        : compatibleCandidateMatches;
    const candidateMatches = preferMostSpecificRoutineCandidates
        ? filterRoutineNameMatchesByKnownArguments(source, statementRange, orderedCandidateMatches, caller, globalVariables, symbols, routines)
        : orderedCandidateMatches;
    if (activeRoutineResolutionProfileCounters?.currentCall) {
        activeRoutineResolutionProfileCounters.currentCall.normalizedName =
            nameMatches[0]?.name.name ?? statement;
    }
    if (activeRoutineResolutionProfileCounters?.currentCall) {
        activeRoutineResolutionProfileCounters.currentCall.candidatesExamined = 0;
    }
    if (activeRoutineResolutionProfileCounters) {
        activeRoutineResolutionProfileCounters.nameCandidatesExamined +=
            nameMatches.length;
        activeRoutineResolutionProfileCounters.maxCandidatesPerCall = Math.max(activeRoutineResolutionProfileCounters.maxCandidatesPerCall, nameMatches.length);
    }
    if (nameMatchResult) {
        nameMatchResult.matches = nameMatches;
    }
    // Longer matched names outrank all shorter names in the final selection.
    let resolvedNameEnd;
    let resolvedTrailingNameSuffixMatchLength = 0;
    for (let candidateIndex = 0; candidateIndex < candidateMatches.length; candidateIndex++) {
        const nameMatch = candidateMatches[candidateIndex];
        if (resolvedNameEnd !== undefined &&
            (nameMatch.nameEnd < resolvedNameEnd ||
                ((nameMatch.trailingNameSuffixMatchLength ?? 0) <
                    resolvedTrailingNameSuffixMatchLength))) {
            break;
        }
        if (activeRoutineResolutionProfileCounters?.currentCall) {
            activeRoutineResolutionProfileCounters.currentCall.candidatesExamined++;
        }
        const candidateProfile = activeRoutineResolutionProfileCounters?.currentCall;
        const candidateStartedAt = candidateProfile ? node_perf_hooks_1.performance.now() : 0;
        let argumentSplittingMs = 0;
        let argumentTypeResolutionMs = 0;
        let expressionResolutionMs = 0;
        let candidateArgumentCount;
        candidateArgumentCount = 0;
        const { routine, name: routineName, nameEnd, implicitDefiniteArticle } = nameMatch;
        let returnMarker;
        if (routine.returnParameter) {
            if (returnMarkersByNameEnd.has(nameEnd)) {
                if (activeRoutineResolutionProfileCounters) {
                    activeRoutineResolutionProfileCounters.returnMarkerCacheHits++;
                }
                returnMarker = returnMarkersByNameEnd.get(nameEnd);
            }
            else {
                if (activeRoutineResolutionProfileCounters) {
                    activeRoutineResolutionProfileCounters.returnMarkerCacheMisses++;
                }
                returnMarker = findWordOutsideStrings(source, nameEnd, statementRange.end, 'returning');
                returnMarkersByNameEnd.set(nameEnd, returnMarker);
            }
        }
        const parameters = returnMarker && routine.returnParameter
            ? [...nameMatch.parameters, routine.returnParameter]
            : nameMatch.parameters;
        if (parameters.length === 0) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedNoParameters++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'no-parameters');
            continue;
        }
        if (nameEnd < statementRange.end &&
            !/\s/u.test(source[nameEnd] ?? '')) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByWhitespace++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'whitespace');
            continue;
        }
        const callQualifier = findTrailingParentheticalQualifier(source, nameEnd, statementRange.end);
        if (routineName.qualifier !== callQualifier?.text) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByQualifier++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'qualifier');
            continue;
        }
        const argumentEnd = trimRoutineTrailingNameSuffix(source, nameEnd, callQualifier?.start ?? statementRange.end, nameMatch.trailingNameSuffix);
        const hasArticleBeforeLiteral = hasArticleBeforeScalarLiteral(source, {
            start: nameEnd,
            end: argumentEnd
        });
        if (hasArticleBeforeLiteral) {
            if (activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters.candidatesRejectedByArticleLiteral++;
                if (activeRoutineResolutionProfileCounters.currentCall) {
                    activeRoutineResolutionProfileCounters.currentCall
                        .candidatesRejectedByArticleLiteral++;
                }
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'article-literal');
            continue;
        }
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters
                .candidatesReachingArgumentEvaluation++;
            if (activeRoutineResolutionProfileCounters.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesReachingArgumentEvaluation++;
            }
        }
        const argumentSplittingStartedAt = candidateProfile
            ? node_perf_hooks_1.performance.now()
            : 0;
        const parsedArgumentsKey = `${nameEnd}:${argumentEnd}`;
        let parsedArguments = parsedArgumentsByNameEnd.get(parsedArgumentsKey);
        if (activeRoutineResolutionProfileCounters) {
            if (parsedArguments) {
                activeRoutineResolutionProfileCounters.parsedArgumentsCacheHits++;
            }
            else {
                activeRoutineResolutionProfileCounters.parsedArgumentsCacheMisses++;
            }
        }
        if (!parsedArguments) {
            const argumentRange = trimRange(source, nameEnd, argumentEnd);
            const localVariable = parseLocalVariableDeclaration(source, argumentRange, symbols);
            let argumentsList;
            const localVariablesByArgument = new Map();
            if (localVariable?.inputArgumentRange) {
                const precedingArgumentsRange = trimTrailingWord(source, trimRange(source, argumentRange.start, localVariable.range.start), 'to');
                argumentsList = [
                    ...splitRoutineArguments(source, precedingArgumentsRange).filter(argument => normalizeTypeName(source.slice(argument.start, argument.end)) !== 'to'),
                    localVariable.name.range,
                    localVariable.inputArgumentRange
                ];
                localVariablesByArgument.set(argumentsList.length - 2, localVariable);
            }
            else {
                argumentsList = splitRoutineArguments(source, argumentRange);
            }
            parsedArguments = {
                argumentsList,
                localVariablesByArgument
            };
            parsedArgumentsByNameEnd.set(parsedArgumentsKey, parsedArguments);
        }
        let { argumentsList } = parsedArguments;
        const localVariablesByArgument = new Map(parsedArguments.localVariablesByArgument);
        const argumentRange = trimRange(source, nameEnd, argumentEnd);
        const parameterSignature = parameters.map(parameter => `${parameter.name.range.start}:${parameter.name.range.end}:` +
            `${parameter.type.range.start}:${parameter.type.range.end}`).join(',');
        const argumentRangeKey = `${argumentRange.start}:${argumentRange.end}`;
        let separatedByRoutine = parameterSeparatedArgumentsByRange.get(argumentRangeKey);
        if (!separatedByRoutine) {
            separatedByRoutine = new Map();
            parameterSeparatedArgumentsByRange.set(argumentRangeKey, separatedByRoutine);
        }
        let separatedByParameterSignature = separatedByRoutine.get(routine);
        if (!separatedByParameterSignature) {
            separatedByParameterSignature = new Map();
            separatedByRoutine.set(routine, separatedByParameterSignature);
        }
        let parameterSeparatedArguments;
        if (separatedByParameterSignature.has(parameterSignature)) {
            parameterSeparatedArguments =
                separatedByParameterSignature.get(parameterSignature) ?? undefined;
            if (activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters
                    .parameterSeparatedArgumentsCacheHits++;
                if (activeRoutineResolutionProfileCounters.currentCall) {
                    activeRoutineResolutionProfileCounters.currentCall
                        .parameterSeparatedArgumentsCacheHits++;
                }
            }
        }
        else {
            parameterSeparatedArguments = splitRoutineArgumentsUsingParameterSeparators(source, argumentRange, parameters, routine);
            separatedByParameterSignature.set(parameterSignature, parameterSeparatedArguments ?? null);
            if (activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters
                    .parameterSeparatedArgumentsCacheMisses++;
                if (activeRoutineResolutionProfileCounters.currentCall) {
                    activeRoutineResolutionProfileCounters.currentCall
                        .parameterSeparatedArgumentsCacheMisses++;
                }
            }
        }
        argumentsList = parameterSeparatedArguments ?? argumentsList;
        if (argumentsList.length < parameters.length &&
            localVariablesByArgument.size === 0) {
            argumentsList = splitScalarRoutineArguments(source, argumentsList, parameters, caller, globalVariables, symbols, routines);
        }
        argumentsList = trimScalarRoutineArgumentPrefixes(source, argumentsList, parameters, symbols);
        if (localVariablesByArgument.size === 0) {
            argumentsList = argumentsList.map((argument, index) => {
                const argumentLocalVariable = parseLocalVariableDeclaration(source, argument, symbols);
                if (!argumentLocalVariable) {
                    return argument;
                }
                const article = readWord(source, argument.start, argument.end);
                const hasNameMarker = Boolean(findAnyWord(source, article?.end ?? argument.end, argument.end, localVariableNameMarkers));
                argumentLocalVariable.implicit = !hasNameMarker;
                localVariablesByArgument.set(index, argumentLocalVariable);
                return argumentLocalVariable.name.range;
            });
        }
        candidateArgumentCount = argumentsList.length;
        if (candidateProfile) {
            argumentSplittingMs = node_perf_hooks_1.performance.now() - argumentSplittingStartedAt;
        }
        if (argumentsList.length !== parameters.length) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByArgumentCount++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'argument-count');
            continue;
        }
        if (preferMostSpecificRoutineCandidates &&
            argumentsList.some((argument, index) => isIncompatibleLiteralRoutineArgument(source, argument, parameters[index].type.name, symbols))) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByTypeCompatibility++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'type-compatibility');
            continue;
        }
        if (argumentsList.some((argument, index) => !matchesScalarRoutineArgumentNumber(source, argument, parameters[index], caller, globalVariables, symbols))) {
            continue;
        }
        const separatorMatch = getRoutineArgumentSeparatorMatch(source, argumentsList, parameters, routine);
        if (separatorMatch?.mismatch &&
            argumentsList.slice(1).some(argument => isScalarRoutineLiteral(source, argument))) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedBySeparatorMismatch++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'separator-mismatch');
            continue;
        }
        const separatorDistance = separatorMatch?.distance ?? 0;
        const distances = [];
        const exactArgumentTypes = new Array(argumentsList.length).fill(undefined);
        const fieldAccesses = [];
        const variableAccesses = [];
        const computedFieldAccesses = [];
        const typeReferences = [];
        for (let index = 0; index < argumentsList.length; index++) {
            const parameter = parameters[index];
            const localVariable = localVariablesByArgument.get(index);
            const argumentTypeStartedAt = candidateProfile
                ? node_perf_hooks_1.performance.now()
                : 0;
            const typeCast = localVariable
                ? undefined
                : parseTypeCast(source, argumentsList[index], symbols);
            if (typeCast) {
                typeReferences.push(typeCast.type);
            }
            const typeOperatorArgument = localVariable
                ? undefined
                : resolveTypeOperatorArgument(source, argumentsList[index], symbols);
            if (typeOperatorArgument) {
                typeReferences.push(typeOperatorArgument.operandType);
            }
            const scalarArgumentType = localVariable
                ? undefined
                : resolveScalarRoutineArgumentType(source, argumentsList[index], parameter.type, symbols);
            const hasImplicitDefiniteArticle = hasContractedDefiniteArticleBefore(source, argumentsList[index].start, nameEnd);
            const argumentType = localVariable
                ? localVariable.type
                : scalarArgumentType ??
                    typeOperatorArgument?.valueType ??
                    resolveRoutineArgumentTypeForParameter(source, argumentsList[index], caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, hasImplicitDefiniteArticle || implicitDefiniteArticle === true, diagnostics, argumentTypeResolutionCache, parameter.type.name);
            if (candidateProfile) {
                argumentTypeResolutionMs +=
                    node_perf_hooks_1.performance.now() - argumentTypeStartedAt;
            }
            if (scalarArgumentType) {
                typeReferences.push(scalarArgumentType);
            }
            const expressionStartedAt = candidateProfile
                ? node_perf_hooks_1.performance.now()
                : 0;
            const expressionRange = argumentsList[index];
            let parsedExpression;
            if (!localVariable) {
                const expressionRangeKey = `${expressionRange.start}:${expressionRange.end}`;
                if (expressionByRange.has(expressionRangeKey)) {
                    parsedExpression = expressionByRange.get(expressionRangeKey) ?? null;
                    if (activeRoutineResolutionProfileCounters) {
                        activeRoutineResolutionProfileCounters
                            .routineExpressionParseCacheHits++;
                        if (activeRoutineResolutionProfileCounters.currentCall) {
                            activeRoutineResolutionProfileCounters.currentCall
                                .routineExpressionParseCacheHits++;
                        }
                    }
                }
                else {
                    parsedExpression = parseRoutineExpression(source, expressionRange, []) ?? null;
                    expressionByRange.set(expressionRangeKey, parsedExpression);
                    if (activeRoutineResolutionProfileCounters) {
                        activeRoutineResolutionProfileCounters
                            .routineExpressionParseCacheMisses++;
                        if (activeRoutineResolutionProfileCounters.currentCall) {
                            activeRoutineResolutionProfileCounters.currentCall
                                .routineExpressionParseCacheMisses++;
                        }
                    }
                }
            }
            const argumentTypeIsCompatible = argumentType &&
                getRoutineArgumentTypeDistance(argumentType, parameter.type.name, symbols) !== undefined;
            const expressionType = localVariable || argumentTypeIsCompatible
                ? undefined
                : resolveRoutineExpressionType(source, expressionRange, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, parsedExpression, argumentTypeResolutionCache, hasImplicitDefiniteArticle || implicitDefiniteArticle === true);
            if (candidateProfile) {
                expressionResolutionMs += node_perf_hooks_1.performance.now() - expressionStartedAt;
            }
            const distance = argumentType
                ? getRoutineArgumentTypeDistance(argumentType, parameter.type.name, symbols) ?? getLiteralRoutineArgumentTypeDistance(source, argumentsList[index], parameter.type.name, symbols)
                : undefined;
            const compatibleDistance = distance ?? (expressionType
                ? getRoutineExpressionTypeDistance(expressionType, parameter.type.name, symbols)
                : undefined);
            if (compatibleDistance === undefined) {
                break;
            }
            if (argumentsList.length === parameters.length &&
                argumentType &&
                !localVariable &&
                !typeOperatorArgument &&
                !typeCast &&
                !expressionType &&
                (scalarArgumentType ||
                    (!hasImplicitDefiniteArticle &&
                        !implicitDefiniteArticle &&
                        isSimpleDefiniteArticleRoutineVariableArgument(source, argumentsList[index], caller, globalVariables)))) {
                exactArgumentTypes[index] = argumentType;
            }
            distances.push(compatibleDistance);
        }
        if (distances.length !== argumentsList.length) {
            if (activeRoutineResolutionProfileCounters?.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .candidatesRejectedByTypeCompatibility++;
            }
            recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0, 'type-compatibility');
            continue;
        }
        const totalDistance = distances.reduce((total, distance) => total + distance, 0);
        matchingCalls.push({
            call: {
                name: createTypeReference(source, {
                    start: statementRange.start,
                    end: nameEnd
                }),
                qualifierRange: callQualifier
                    ? { start: callQualifier.start, end: statementRange.end }
                    : undefined,
                arguments: argumentsList.map(range => createTypeReference(source, range)),
                typeReferences,
                fieldAccesses,
                variableAccesses,
                computedFieldAccesses,
                localVariables: [...localVariablesByArgument.values()],
                target: routine
            },
            distance: totalDistance,
            nameLength: nameEnd - statementRange.start,
            trailingNameSuffixMatchLength: nameMatch.trailingNameSuffixMatchLength ?? 0,
            separatorSpecificity: separatorMatch?.specificity ?? 0,
            separatorDistance
        });
        recordSlowRoutineCandidate(candidateProfile, nameMatch, candidateIndex, parameters, candidateArgumentCount, argumentSplittingMs, argumentTypeResolutionMs, expressionResolutionMs, candidateProfile ? node_perf_hooks_1.performance.now() - candidateStartedAt : 0);
        if (preferMostSpecificRoutineCandidates) {
            resolvedNameEnd ??= nameEnd;
            resolvedTrailingNameSuffixMatchLength = Math.max(resolvedTrailingNameSuffixMatchLength, nameMatch.trailingNameSuffixMatchLength ?? 0);
            if (!routine.returnParameter &&
                distances.every(distance => distance === 0) &&
                exactArgumentTypes.every((type) => type !== undefined) &&
                separatorDistance === 0 &&
                matchingCalls.length === 1 &&
                canStopRoutineCandidateSearchAfterExactTypeMatch(source, statementRange, candidateMatches, candidateIndex, nameMatch, argumentEnd, argumentsList, exactArgumentTypes, symbols)) {
                break;
            }
        }
    }
    const resolvedCall = matchingCalls.sort((first, second) => second.nameLength - first.nameLength ||
        second.trailingNameSuffixMatchLength -
            first.trailingNameSuffixMatchLength ||
        first.distance - second.distance ||
        second.separatorSpecificity - first.separatorSpecificity ||
        first.separatorDistance - second.separatorDistance)[0]?.call;
    if (!resolvedCall) {
        recordUnresolvedRoutineCallReferences(source, statementRange, routines, caller, globalVariables, symbols, nameMatches);
    }
    return resolvedCall;
}
function getRoutineArgumentSeparatorMatch(source, argumentsList, parameters, routine) {
    if (!activeRoutineResolutionProfileCounters) {
        return getRoutineArgumentSeparatorMatchCore(source, argumentsList, parameters, routine);
    }
    const range = {
        start: argumentsList[0]?.start ?? 0,
        end: argumentsList[argumentsList.length - 1]?.end ?? 0
    };
    return profileRoutineResolutionHelper('getRoutineArgumentSeparatorMatch', range, () => getRoutineArgumentSeparatorMatchCore(source, argumentsList, parameters, routine));
}
function getRoutineArgumentSeparatorMatchCore(source, argumentsList, parameters, routine) {
    const expectedSeparators = getRoutineParameterSeparators(source, parameters, routine);
    if (!expectedSeparators) {
        return { distance: 0, mismatch: false, specificity: 0 };
    }
    const specificity = expectedSeparators.reduce((total, separators) => total + separators.length, 0);
    let distance = 0;
    let mismatch = expectedSeparators.length !== argumentsList.length - 1;
    distance += Math.abs(expectedSeparators.length - (argumentsList.length - 1)) * 4;
    const wordPattern = /\p{L}+/gu;
    for (let index = 0; index < argumentsList.length - 1; index++) {
        const gapStart = argumentsList[index].end;
        const gapEnd = argumentsList[index + 1].start;
        const gapWords = [];
        wordPattern.lastIndex = gapStart;
        let wordMatch;
        while ((wordMatch = wordPattern.exec(source)) && wordMatch.index < gapEnd) {
            gapWords.push(wordMatch[0].toLowerCase());
        }
        const actualSeparators = getRoutineParameterSeparatorWords(gapWords);
        const expected = expectedSeparators[index] ?? [];
        if (actualSeparators.length !== expected.length) {
            mismatch = true;
        }
        distance += Math.abs(actualSeparators.length - expected.length) * 4;
        for (let separatorIndex = 0; separatorIndex < Math.min(actualSeparators.length, expected.length); separatorIndex++) {
            if (normalizeRoutineSeparatorWord(actualSeparators[separatorIndex]) !==
                normalizeRoutineSeparatorWord(expected[separatorIndex])) {
                mismatch = true;
                distance += 4;
            }
            else if (actualSeparators[separatorIndex].toLowerCase() !==
                expected[separatorIndex].toLowerCase()) {
                distance++;
            }
        }
    }
    return { distance, mismatch, specificity: mismatch ? 0 : specificity };
}
function trimRoutineTrailingNameSuffix(source, start, end, trailingNameSuffix) {
    if (!trailingNameSuffix) {
        return end;
    }
    const expectedSuffix = normalizeRoutineName(trailingNameSuffix);
    const callEnd = trimRange(source, start, end).end;
    const words = [...source.slice(start, callEnd).matchAll(/\S+/gu)];
    for (const word of words) {
        const suffixStart = start + (word.index ?? 0);
        if (normalizeRoutineName(source.slice(suffixStart, callEnd)) ===
            expectedSuffix) {
            return suffixStart;
        }
    }
    return end;
}
function getRoutineTrailingNameSuffixMatchLength(source, statementRange, nameMatch) {
    if (!nameMatch.trailingNameSuffix) {
        return 0;
    }
    const qualifier = findTrailingParentheticalQualifier(source, nameMatch.nameEnd, statementRange.end);
    const suffixEnd = trimRange(source, nameMatch.nameEnd, qualifier?.start ?? statementRange.end).end;
    const suffixStart = trimRoutineTrailingNameSuffix(source, nameMatch.nameEnd, suffixEnd, nameMatch.trailingNameSuffix);
    return suffixStart < suffixEnd ? suffixEnd - suffixStart : 0;
}
function getRoutineParameterSeparators(source, parameters, routine) {
    const parameterVariants = [
        routine.parameters,
        ...routine.alternateParameters
    ];
    const parameterVariantIndex = parameterVariants.findIndex(variant => variant.length === parameters.length &&
        variant.every((parameter, index) => parameter.type.range.start === parameters[index].type.range.start &&
            parameter.type.range.end === parameters[index].type.range.end));
    const storedSeparators = parameterVariantIndex === -1
        ? undefined
        : routine.parameterSeparators?.[parameterVariantIndex];
    if (storedSeparators) {
        return storedSeparators;
    }
    if (routine.range.end > source.length ||
        routine.name.range.end > source.length ||
        normalizeRoutineName(source.slice(routine.name.range.start, routine.name.range.end)) !==
            normalizeRoutineName(routine.name.name)) {
        return undefined;
    }
    return getHeaderRoutineParameterSeparators(source, parameters);
}
function getHeaderRoutineParameterSeparators(source, parameters) {
    const wordPattern = /\p{L}+/gu;
    return parameters.slice(0, -1).map((parameter, index) => {
        const nextParameter = parameters[index + 1];
        const words = [];
        wordPattern.lastIndex = parameter.type.range.end;
        let match;
        while ((match = wordPattern.exec(source)) &&
            match.index < nextParameter.type.range.start) {
            words.push(match[0].toLowerCase());
        }
        let nextParameterArticleIndex = -1;
        for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
            if (indefiniteArticles.has(words[wordIndex])) {
                nextParameterArticleIndex = wordIndex;
            }
        }
        if (nextParameterArticleIndex !== -1) {
            const separators = words.slice(0, nextParameterArticleIndex);
            return getRoutineParameterSeparatorWords(separators);
        }
        return getRoutineParameterSeparatorWords(words);
    });
}
function getRoutineParameterSeparatorWords(words) {
    const markerIndex = words.findIndex(word => localVariableNameMarkers.has(word));
    let wordsWithoutName = words;
    if (markerIndex !== -1) {
        const wordsAfterNameMarker = words.slice(markerIndex + 1);
        const firstSeparatorIndex = wordsAfterNameMarker.findIndex(word => routineNameDelimiters.has(word) || conjunctions.has(word));
        wordsWithoutName = firstSeparatorIndex === -1
            ? []
            : wordsAfterNameMarker.slice(firstSeparatorIndex);
    }
    return wordsWithoutName.filter(word => !articles.has(word));
}
function isScalarRoutineLiteral(source, range) {
    return /^\s*[+-]?\d/u.test(source.slice(range.start, range.end));
}
function matchesScalarRoutineArgumentNumber(source, argument, parameter, caller, globalVariables, symbols) {
    if (!symbols.lookup(parameter.type.name)?.isScalar) {
        return true;
    }
    const firstWord = readWord(source, argument.start, argument.end);
    const precedingWord = source.slice(0, argument.start)
        .match(/([\p{L}]+)\s*$/u)?.[1];
    const hasDefiniteArticle = [precedingWord, firstWord?.value]
        .some(word => word !== undefined &&
        definiteArticles.has(word.toLowerCase()));
    if (hasDefiniteArticle) {
        const variableNameRange = firstWord &&
            definiteArticles.has(firstWord.value.toLowerCase())
            ? trimRange(source, firstWord.end, argument.end)
            : argument;
        const variableName = normalizeTypeName(source.slice(variableNameRange.start, variableNameRange.end));
        if (findRoutineVariable(caller, variableName) ||
            findGlobalVariable(globalVariables, variableName)) {
            return true;
        }
    }
    const argumentNumber = getRoutineArgumentNumber(source, argument, parameter, symbols);
    if (!argumentNumber) {
        return true;
    }
    const parameterNumber = getRoutineParameterNumber(parameter, symbols);
    return parameterNumber === undefined || parameterNumber === argumentNumber;
}
function getRoutineArgumentNumber(source, argument, parameter, symbols) {
    let numericStart = isScalarRoutineLiteral(source, argument)
        ? argument.start
        : undefined;
    if (numericStart === undefined) {
        const precedingNumber = source.slice(0, argument.start)
            .match(/([+-]?\d+(?:\+[+-]?\d+\/[+-]?\d+|\/[+-]?\d+)?)\s*$/u);
        if (precedingNumber) {
            numericStart = argument.start - precedingNumber[0].length;
        }
    }
    if (numericStart !== undefined &&
        findScalarRoutineLiteral(source, numericStart, argument.end, parameter.type, symbols)) {
        return 'plural';
    }
    const type = symbols.lookup(parameter.type.name);
    if (type) {
        const argumentName = normalizeTypeName(source.slice(argument.start, argument.end));
        const pluralName = normalizeTypeName(type.pluralName);
        if (pluralName !== type.normalizedName &&
            argumentName.endsWith(pluralName)) {
            return 'plural';
        }
        if (argumentName.endsWith(type.normalizedName)) {
            return 'singular';
        }
    }
    return undefined;
}
function getRoutineParameterNumber(parameter, symbols) {
    if (parameter.grammaticalNumber) {
        return parameter.grammaticalNumber;
    }
    const type = symbols.lookup(parameter.type.name);
    if (!type) {
        return undefined;
    }
    const pluralName = normalizeTypeName(type.pluralName);
    if (pluralName !== type.normalizedName &&
        normalizeTypeName(parameter.type.name) === pluralName) {
        return 'plural';
    }
    if (normalizeTypeName(parameter.type.name) === type.normalizedName) {
        return 'singular';
    }
    return undefined;
}
function hasArticleBeforeScalarLiteral(source, range) {
    const cache = activeRoutineCallResolutionCaches
        ?.articleBeforeScalarLiteralByRange;
    const cacheKey = `${range.start}:${range.end}`;
    if (cache?.has(cacheKey)) {
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.articleRangeCacheHits++;
            if (activeRoutineResolutionProfileCounters.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .articleRangeCacheHits++;
            }
        }
        return cache.get(cacheKey) ?? false;
    }
    const result = activeRoutineResolutionProfileCounters
        ? profileRoutineResolutionHelper('hasArticleBeforeScalarLiteral', range, () => hasArticleBeforeScalarLiteralCore(source, range))
        : hasArticleBeforeScalarLiteralCore(source, range);
    if (cache) {
        cache.set(cacheKey, result);
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.articleRangeCacheMisses++;
            if (activeRoutineResolutionProfileCounters.currentCall) {
                activeRoutineResolutionProfileCounters.currentCall
                    .articleRangeCacheMisses++;
            }
        }
    }
    return result;
}
function hasArticleBeforeScalarLiteralCore(source, range) {
    const quotedRanges = findQuotedRanges(source, range);
    let quotedRangeIndex = 0;
    const words = [];
    const wordPattern = /[\p{L}]+|[+-]?\d+/gu;
    const rangeText = source.slice(range.start, range.end);
    let word;
    while ((word = wordPattern.exec(rangeText))) {
        const wordStart = range.start + word.index;
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= wordStart) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            wordStart >= quotedRange.start &&
            wordStart < quotedRange.end) {
            wordPattern.lastIndex = quotedRange.end - range.start;
            continue;
        }
        const hexadecimalStart = wordStart > range.start &&
            source[wordStart - 1] === '$'
            ? wordStart - 1
            : -1;
        const hexadecimalEnd = hexadecimalStart === -1
            ? undefined
            : getHexadecimalRoutineArgumentLiteralEnd(source, hexadecimalStart, range.end);
        if (hexadecimalEnd !== undefined) {
            wordPattern.lastIndex = hexadecimalEnd - range.start;
            continue;
        }
        words.push(word[0]);
    }
    return words.some((word, index) => indefiniteArticles.has(word.toLowerCase()) &&
        /^\s*[+-]?\d/u.test(words[index + 1] ?? ''));
}
function splitRoutineArgumentsUsingParameterSeparators(source, range, parameters, routine) {
    if (!activeRoutineResolutionProfileCounters) {
        return splitRoutineArgumentsUsingParameterSeparatorsCore(source, range, parameters, routine);
    }
    return profileRoutineResolutionHelper('splitRoutineArgumentsUsingParameterSeparators', range, () => splitRoutineArgumentsUsingParameterSeparatorsCore(source, range, parameters, routine));
}
function splitRoutineArgumentsUsingParameterSeparatorsCore(source, range, parameters, routine) {
    const expectedSeparators = getRoutineParameterSeparators(source, parameters, routine);
    if (!expectedSeparators ||
        expectedSeparators.length !== parameters.length - 1) {
        return undefined;
    }
    const words = [];
    const quotedRanges = findQuotedRanges(source, range);
    let quotedRangeIndex = 0;
    const wordPattern = /\p{L}+/gu;
    wordPattern.lastIndex = range.start;
    let wordMatch;
    while ((wordMatch = wordPattern.exec(source)) && wordMatch.index < range.end) {
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= wordMatch.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            wordMatch.index >= quotedRange.start &&
            wordMatch.index < quotedRange.end) {
            continue;
        }
        const literalStart = wordMatch.index > range.start &&
            source[wordMatch.index - 1] === '$'
            ? wordMatch.index - 1
            : -1;
        const hexadecimalLiteralEnd = literalStart !== -1
            ? getHexadecimalRoutineArgumentLiteralEnd(source, literalStart, range.end)
            : undefined;
        if (hexadecimalLiteralEnd !== undefined) {
            wordPattern.lastIndex = hexadecimalLiteralEnd;
            continue;
        }
        words.push(wordMatch);
    }
    const normalizedExpectedSeparators = expectedSeparators.map(separators => separators.map(normalizeRoutineSeparatorWord));
    const argumentsList = [];
    let argumentStart = range.start;
    let wordIndex = 0;
    for (let index = 0; index < normalizedExpectedSeparators.length; index++) {
        const separators = normalizedExpectedSeparators[index];
        if (separators.length === 0) {
            const parameterStart = findRoutineParameterStart(words, wordIndex, range.end, parameters[index + 1]);
            if (!parameterStart) {
                return undefined;
            }
            argumentsList.push(trimRange(source, argumentStart, words[parameterStart.wordIndex].index));
            argumentStart = words[parameterStart.wordIndex].index;
            wordIndex = parameterStart.nextWordIndex;
            continue;
        }
        let firstSeparator;
        let lastSeparator;
        for (const separator of separators) {
            const article = readWord(source, argumentStart, range.end);
            const firstArgumentWord = article && getRoutineArgumentArticle(article.value)
                ? readWord(source, article.end, range.end)
                : undefined;
            let matchedSeparator;
            while (wordIndex < words.length) {
                const word = words[wordIndex++];
                const wordEnd = word.index + word[0].length;
                if (word.index === firstArgumentWord?.start ||
                    word.index > range.start && source[word.index - 1] === '-' ||
                    source[wordEnd] === '-') {
                    continue;
                }
                if (normalizeRoutineSeparatorWord(word[0]) ===
                    separator) {
                    matchedSeparator = word;
                    break;
                }
            }
            if (!matchedSeparator) {
                return undefined;
            }
            firstSeparator ??= matchedSeparator;
            lastSeparator = matchedSeparator;
        }
        if (!firstSeparator ||
            !lastSeparator ||
            firstSeparator.index === undefined ||
            lastSeparator.index === undefined) {
            return undefined;
        }
        const firstSeparatorStart = firstSeparator.index;
        const lastSeparatorEnd = lastSeparator.index + lastSeparator[0].length;
        argumentsList.push(trimRange(source, argumentStart, firstSeparatorStart));
        argumentStart = skipWhitespace(source, lastSeparatorEnd, range.end);
    }
    argumentsList.push(trimRange(source, argumentStart, range.end));
    return argumentsList.every(argument => argument.start < argument.end)
        ? argumentsList
        : undefined;
}
function findRoutineParameterStart(words, startWordIndex, rangeEnd, parameter) {
    const expectedWordVariants = [
        parameter.type.name,
        pluralizeTypeName(parameter.type.name)
    ].map(typeName => [...typeName.matchAll(/\p{L}+/gu)].map(match => match[0].toLowerCase()));
    for (let wordIndex = startWordIndex; wordIndex < words.length && words[wordIndex].index < rangeEnd; wordIndex++) {
        if (!getRoutineArgumentArticle(words[wordIndex][0])) {
            continue;
        }
        for (const expectedWords of expectedWordVariants) {
            if (expectedWords.length > 0 &&
                expectedWords.every((word, offset) => words[wordIndex + offset + 1]?.[0].toLowerCase() === word &&
                    words[wordIndex + offset + 1].index < rangeEnd)) {
                return {
                    wordIndex,
                    nextWordIndex: wordIndex + expectedWords.length + 1
                };
            }
        }
    }
    return undefined;
}
const routineSeparatorNormalizationCache = new Map();
const routineSeparatorNormalizationCacheLimit = 512;
function normalizeRoutineSeparatorWord(word) {
    const cached = routineSeparatorNormalizationCache.get(word);
    if (cached !== undefined) {
        if (activeRoutineResolutionProfileCounters) {
            activeRoutineResolutionProfileCounters.separatorNormalizationCacheHits++;
        }
        return cached;
    }
    if (activeRoutineResolutionProfileCounters) {
        activeRoutineResolutionProfileCounters.separatorNormalizationCacheMisses++;
    }
    const normalized = word.toLowerCase();
    const expanded = getRoutineContractionFirstWord(normalized) ?? normalized;
    const result = routineWordReplacements.get(expanded) ?? expanded;
    if (routineSeparatorNormalizationCache.size >= routineSeparatorNormalizationCacheLimit) {
        const oldestWord = routineSeparatorNormalizationCache.keys().next().value;
        if (oldestWord !== undefined) {
            routineSeparatorNormalizationCache.delete(oldestWord);
        }
    }
    routineSeparatorNormalizationCache.set(word, result);
    return result;
}
function getRoutineContractionFirstWord(word) {
    const contraction = routineContractions.get(word);
    if (!contraction) {
        return undefined;
    }
    const separator = contraction.indexOf(' ');
    return separator === -1 ? contraction : contraction.slice(0, separator);
}
function isRoutineArgumentLiteralStart(source, index) {
    const character = source[index];
    if (character === '"') {
        return true;
    }
    if (character === '$') {
        const next = source[index + 1]?.toLowerCase();
        return Boolean(next && /[a-f\d]/u.test(next));
    }
    const digitStart = character === '+' || character === '-'
        ? index + 1
        : index;
    const digit = source.charCodeAt(digitStart);
    return digit >= 48 && digit <= 57;
}
function getHexadecimalRoutineArgumentLiteralEnd(source, start, end) {
    if (!isRoutineArgumentLiteralStart(source, start)) {
        return undefined;
    }
    const literal = /^\$[a-f\d]+/iu.exec(source.slice(start, end));
    if (!literal) {
        return undefined;
    }
    const literalEnd = start + literal[0].length;
    const nextCharacter = source[literalEnd] ?? '';
    return isWordCharacter(nextCharacter) || isIdentifierJoiner(nextCharacter)
        ? undefined
        : literalEnd;
}
function recordUnresolvedRoutineCallReferences(source, statement, routines, caller, globalVariables, symbols, nameMatches) {
    const nameMatch = nameMatches
        .filter(match => match.parameters.length > 0)
        .sort((first, second) => second.nameEnd - first.nameEnd || first.order - second.order)[0];
    if (!nameMatch) {
        return;
    }
    const argumentRange = trimRange(source, nameMatch.nameEnd, statement.end);
    let argumentsList = splitRoutineArguments(source, argumentRange);
    if (argumentsList.length < nameMatch.parameters.length) {
        argumentsList = splitScalarRoutineArguments(source, argumentsList, nameMatch.parameters, caller, globalVariables, symbols, routines);
    }
    const variableAccesses = [];
    const typeReferences = [];
    for (let index = 0; index < argumentsList.length; index++) {
        const range = argumentsList[index];
        const typeCast = parseTypeCast(source, range, symbols);
        if (typeCast) {
            typeReferences.push(typeCast.type);
        }
        const scalarType = resolveScalarRoutineArgumentType(source, range, nameMatch.parameters[index]?.type ?? nameMatch.parameters[0].type, symbols);
        if (scalarType) {
            typeReferences.push(scalarType);
            continue;
        }
        resolveRoutineArgumentType(source, range, caller, globalVariables, symbols, [], routines, [], variableAccesses);
    }
    caller.calls.push({
        name: createTypeReference(source, {
            start: statement.start,
            end: nameMatch.nameEnd
        }),
        arguments: argumentsList.map(range => createTypeReference(source, range)),
        variableAccesses,
        typeReferences
    });
}
function trimScalarRoutineArgumentPrefixes(source, argumentsList, parameters, symbols) {
    return argumentsList.map((argument, index) => {
        const expectedType = parameters[index]?.type;
        if (!expectedType) {
            return argument;
        }
        const scalarType = symbols.lookup(expectedType.name);
        if (!scalarType?.isScalar) {
            return argument;
        }
        for (let literalStart = argument.start; literalStart < argument.end; literalStart++) {
            if (literalStart > argument.start &&
                !/\s/u.test(source[literalStart - 1])) {
                continue;
            }
            const scalarRange = findScalarRoutineLiteral(source, literalStart, argument.end, expectedType, symbols);
            if (scalarRange) {
                return scalarRange;
            }
        }
        return argument;
    });
}
function splitScalarRoutineArguments(source, argumentsList, parameters, caller, globalVariables, symbols, routines) {
    if (!activeRoutineResolutionProfileCounters) {
        return splitScalarRoutineArgumentsCore(source, argumentsList, parameters, caller, globalVariables, symbols, routines);
    }
    const range = {
        start: argumentsList[0]?.start ?? 0,
        end: argumentsList[argumentsList.length - 1]?.end ?? 0
    };
    return profileRoutineResolutionHelper('splitScalarRoutineArguments', range, () => splitScalarRoutineArgumentsCore(source, argumentsList, parameters, caller, globalVariables, symbols, routines));
}
function splitScalarRoutineArgumentsCore(source, argumentsList, parameters, caller, globalVariables, symbols, routines) {
    const result = [...argumentsList];
    for (let index = 0; index < result.length && result.length < parameters.length; index++) {
        const argument = result[index];
        const quotedRanges = findQuotedRanges(source, argument);
        let quotedRangeIndex = 0;
        let parenthesisDepth = 0;
        for (let literalStart = argument.start; literalStart < argument.end; literalStart++) {
            while (quotedRangeIndex < quotedRanges.length &&
                quotedRanges[quotedRangeIndex].end <= literalStart) {
                quotedRangeIndex++;
            }
            const quotedRange = quotedRanges[quotedRangeIndex];
            if (quotedRange && literalStart >= quotedRange.start && literalStart < quotedRange.end) {
                literalStart = quotedRange.end - 1;
                continue;
            }
            if (source[literalStart] === '(') {
                parenthesisDepth++;
                continue;
            }
            if (source[literalStart] === ')') {
                parenthesisDepth = Math.max(0, parenthesisDepth - 1);
                continue;
            }
            if (literalStart === argument.start ||
                parenthesisDepth !== 0 ||
                !/\s/u.test(source[literalStart - 1])) {
                continue;
            }
            const nextParameterType = parameters[index + 1]?.type;
            const scalarLiteralRange = findScalarRoutineLiteral(source, literalStart, argument.end, nextParameterType, symbols);
            const article = scalarLiteralRange
                ? undefined
                : readWord(source, literalStart, argument.end);
            const startsWithArticle = article && (indefiniteArticles.has(article.value.toLowerCase()) ||
                definiteArticles.has(article.value.toLowerCase()));
            if (startsWithArticle &&
                hasArticleBeforeScalarLiteral(source, {
                    start: literalStart,
                    end: argument.end
                })) {
                continue;
            }
            const typedArgumentRange = scalarLiteralRange ??
                (startsWithArticle
                    ? trimRange(source, literalStart, argument.end)
                    : undefined);
            if (!typedArgumentRange || !nextParameterType) {
                continue;
            }
            const prefixRange = trimRange(source, argument.start, literalStart);
            const prefixLocalVariable = parseLocalVariableDeclaration(source, prefixRange, symbols);
            const prefixType = prefixLocalVariable?.type ?? resolveRoutineArgumentType(source, prefixRange, caller, globalVariables, symbols, [], routines, [], []) ?? resolveIndefiniteTypeArgument(source, prefixRange, symbols);
            const suffixType = scalarLiteralRange
                ? resolveScalarRoutineArgumentType(source, typedArgumentRange, nextParameterType, symbols)
                : resolveRoutineArgumentType(source, typedArgumentRange, caller, globalVariables, symbols, [], routines, [], []) ?? resolveIndefiniteTypeArgument(source, typedArgumentRange, symbols);
            if (!prefixType ||
                getRoutineArgumentTypeDistance(prefixType, parameters[index].type.name, symbols) === undefined ||
                !suffixType ||
                getRoutineArgumentTypeDistance(suffixType, nextParameterType.name, symbols) === undefined) {
                continue;
            }
            result.splice(index, 1, prefixRange, typedArgumentRange);
            break;
        }
    }
    return result;
}
const scalarRoutineNumberPrefix = /([+-]?\d+(?:[+-][+-]?\d+\/[+-]?\d+|\/[+-]?\d+)?)(\s+)/uy;
const scalarRoutineTypePatterns = new WeakMap();
const nestedStructureFieldsCache = new WeakMap();
function findScalarRoutineLiteral(source, start, end, expectedType, symbols) {
    if (!expectedType) {
        return undefined;
    }
    scalarRoutineNumberPrefix.lastIndex = start;
    const numberPrefix = scalarRoutineNumberPrefix.exec(source);
    if (!numberPrefix ||
        numberPrefix.index + numberPrefix[0].length > end) {
        return undefined;
    }
    const numberRange = {
        start,
        end: start + numberPrefix[1].length
    };
    if (!parseGlobalVariableLiteral(source, numberRange)) {
        return undefined;
    }
    const typeStart = start + numberPrefix[0].length;
    let typePatterns = scalarRoutineTypePatterns.get(symbols);
    if (!typePatterns) {
        typePatterns = symbols.scalarNames.map(typeName => {
            const escapedTypeName = typeName
                .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
                .replace(/\s+/gu, '\\s+');
            return new RegExp(escapedTypeName, 'iyu');
        });
        scalarRoutineTypePatterns.set(symbols, typePatterns);
    }
    for (const typePattern of typePatterns) {
        typePattern.lastIndex = typeStart;
        const typeMatch = typePattern.exec(source);
        if (!typeMatch ||
            typeMatch.index + typeMatch[0].length > end ||
            typeMatch.index + typeMatch[0].length < end &&
                !/\s/u.test(source[typeMatch.index + typeMatch[0].length])) {
            continue;
        }
        const literalRange = {
            start,
            end: typeMatch.index + typeMatch[0].length
        };
        if ([
            'plus',
            'minus',
            'times',
            'divided by',
            'then'
        ].includes(normalizeTypeName(typeMatch[0])) &&
            parseRoutineExpression(source, { start, end }, [])?.kind === 'binary') {
            continue;
        }
        if (resolveScalarRoutineArgumentType(source, literalRange, expectedType, symbols)) {
            return literalRange;
        }
    }
    return undefined;
}
function diagnoseUnresolvedRoutineCall(source, statement, caller, globalVariables, symbols, diagnostics, routines, nameMatches) {
    if (!activeRoutineResolutionProfileCounters) {
        diagnoseUnresolvedRoutineCallCore(source, statement, caller, globalVariables, symbols, diagnostics, routines, nameMatches);
        return;
    }
    profileRoutineResolutionHelper('diagnoseUnresolvedRoutineCall', statement, () => diagnoseUnresolvedRoutineCallCore(source, statement, caller, globalVariables, symbols, diagnostics, routines, nameMatches));
}
function diagnoseUnresolvedRoutineCallCore(source, statement, caller, globalVariables, symbols, diagnostics, routines, nameMatches) {
    const firstWord = readWord(source, statement.start, statement.end);
    if (!firstWord || builtInStatementStarts.has(firstWord.value.toLowerCase())) {
        return;
    }
    const argumentsByNameEnd = new Map();
    for (const { name, nameEnd, parameters } of nameMatches) {
        if (!parameters.length) {
            continue;
        }
        if (nameEnd >= statement.end || !/\s/u.test(source[nameEnd] ?? '')) {
            continue;
        }
        let argumentsList = argumentsByNameEnd.get(nameEnd);
        if (!argumentsList) {
            const argumentsRange = trimRange(source, nameEnd, statement.end);
            argumentsList = splitRoutineArguments(source, argumentsRange);
            argumentsByNameEnd.set(nameEnd, argumentsList);
        }
        if (argumentsList.length !== parameters.length) {
            continue;
        }
        for (let index = 0; index < argumentsList.length; index++) {
            const argument = argumentsList[index];
            const resolvedArgumentType = resolveRoutineArgumentType(source, argument, caller, globalVariables, symbols, [], routines, [], [], hasContractedDefiniteArticleBefore(source, argument.start, nameEnd));
            if (resolvedArgumentType &&
                isCompatibleType(resolvedArgumentType, parameters[index].type, symbols)) {
                continue;
            }
            const article = readWord(source, argument.start, argument.end);
            if (!article ||
                !definiteArticles.has(article.value.toLowerCase())) {
                continue;
            }
            const variableNameRange = trimRange(source, article.end, argument.end);
            const variableName = normalizeTypeName(source.slice(variableNameRange.start, variableNameRange.end));
            if (resolveVariableType(caller, globalVariables, variableName)) {
                continue;
            }
            const argumentType = findTypeSuffix(source, variableNameRange, symbols);
            if (argumentType &&
                isCompatibleType(argumentType, parameters[index].type, symbols)) {
                diagnostics.push({
                    message: `Unknown variable "${source.slice(variableNameRange.start, variableNameRange.end)}" passed to routine "${name.name}".`,
                    range: variableNameRange
                });
                return;
            }
        }
    }
    diagnostics.push({
        message: `No compatible routine found for "${source.slice(statement.start, statement.end)}".`,
        range: statement
    });
}
function findTypeSuffix(source, nameRange, symbols) {
    const words = [...source.slice(nameRange.start, nameRange.end).matchAll(/\S+/gu)];
    for (let firstWord = 0; firstWord < words.length; firstWord++) {
        const candidateName = words.slice(firstWord).map(word => word[0]).join(' ');
        if (!symbols.lookup(candidateName)) {
            continue;
        }
        const typeStart = nameRange.start + words[firstWord].index;
        return createTypeReference(source, { start: typeStart, end: nameRange.end });
    }
    return undefined;
}
function routineNames(routine) {
    return [routine.name, ...routine.alternateNames];
}
function routineNameQualifierKey(name, qualifier) {
    return `${name}\u0000${qualifier ?? ''}`;
}
const routineNameLookupIndexes = new WeakMap();
function getRoutineNameIndex(routines) {
    const profileCounters = activeRoutineResolutionProfileCounters;
    if (profileCounters) {
        profileCounters.nameIndexLookups++;
    }
    const cachedIndex = routineNameLookupIndexes.get(routines);
    if (cachedIndex) {
        if (profileCounters) {
            profileCounters.nameIndexCacheHits++;
        }
        return cachedIndex;
    }
    if (profileCounters) {
        profileCounters.nameIndexCacheMisses++;
    }
    const byNormalizedName = new Map();
    const byNormalizedNameAndQualifier = new Map();
    const firstWords = new Set();
    let order = 0;
    let maximumNameWords = 0;
    for (const routine of routines) {
        const variants = [
            {
                name: routine.name,
                parameters: routine.parameters,
                trailingNameSuffix: routine.trailingNameSuffix
            },
            ...routine.alternateNames.map((name, index) => ({
                name,
                parameters: routine.alternateParameters[index] ?? routine.parameters,
                trailingNameSuffix: routine.alternateTrailingNameSuffixes?.[index]
            }))
        ];
        for (const { name, parameters, trailingNameSuffix } of variants) {
            const normalizedName = normalizeRoutineName(name.name);
            const firstWord = normalizedName.split(/\s+/u)[0];
            if (firstWord) {
                firstWords.add(firstWord);
            }
            maximumNameWords = Math.max(maximumNameWords, normalizedName.split(/\s+/u).filter(Boolean).length);
            const candidates = byNormalizedName.get(normalizedName) ?? [];
            const candidate = {
                routine,
                name,
                parameters,
                trailingNameSuffix,
                order: order++
            };
            candidates.push(candidate);
            byNormalizedName.set(normalizedName, candidates);
            const qualifierKey = routineNameQualifierKey(normalizedName, name.qualifier);
            const qualifiedCandidates = byNormalizedNameAndQualifier.get(qualifierKey) ?? [];
            qualifiedCandidates.push(candidate);
            byNormalizedNameAndQualifier.set(qualifierKey, qualifiedCandidates);
        }
    }
    const index = {
        byNormalizedName,
        byNormalizedNameAndQualifier,
        firstWords,
        maximumNameWords
    };
    routineNameLookupIndexes.set(routines, index);
    return index;
}
function findRoutineNameMatches(source, range, routines, searchAnyStart = false) {
    const profileCounters = activeRoutineResolutionProfileCounters;
    if (profileCounters) {
        profileCounters.nameMatchSearches++;
    }
    const { byNormalizedName, byNormalizedNameAndQualifier, maximumNameWords } = getRoutineNameIndex(routines);
    const matches = [];
    if (maximumNameWords === 0) {
        return matches;
    }
    const addCandidates = (normalizedName, nameStart, nameEnd, implicitDefiniteArticle, matchedCandidates) => {
        const allCandidates = byNormalizedName.get(normalizedName);
        if (!allCandidates) {
            return;
        }
        const callQualifier = findTrailingParentheticalQualifier(source, nameEnd, range.end)?.text;
        const candidates = byNormalizedNameAndQualifier.get(routineNameQualifierKey(normalizedName, callQualifier));
        if (profileCounters) {
            profileCounters.nameCandidatesSkippedByQualifier +=
                allCandidates.length - (candidates?.length ?? 0);
        }
        for (const candidate of candidates ?? []) {
            if (matchedCandidates.has(candidate)) {
                continue;
            }
            if (profileCounters) {
                profileCounters.nameCandidateChecks++;
            }
            matchedCandidates.add(candidate);
            matches.push({
                ...candidate,
                nameStart,
                nameEnd,
                implicitDefiniteArticle
            });
        }
    };
    for (let nameStart = range.start; nameStart < range.end; nameStart++) {
        if (nameStart > range.start &&
            (!searchAnyStart || isWordCharacter(source[nameStart - 1]))) {
            if (!searchAnyStart) {
                break;
            }
            continue;
        }
        const matchedCandidates = new Set();
        let wordCount = 0;
        let wordStart = nameStart;
        const normalizedWords = [];
        let hasParentheses = false;
        while (wordStart < range.end) {
            while (wordStart < range.end && /\s/u.test(source[wordStart])) {
                wordStart++;
            }
            if (wordStart >= range.end) {
                break;
            }
            let nameEnd = wordStart;
            while (nameEnd < range.end && !/\s/u.test(source[nameEnd])) {
                nameEnd++;
            }
            if (profileCounters) {
                profileCounters.nameSpanChecks++;
            }
            wordCount++;
            if (wordCount > maximumNameWords) {
                break;
            }
            const sourceWord = source.slice(wordStart, nameEnd);
            hasParentheses ||= sourceWord.includes('(') || sourceWord.includes(')');
            if (!hasParentheses) {
                appendNormalizedRoutineWord(normalizedWords, sourceWord);
            }
            const normalizedName = hasParentheses
                ? normalizeRoutineName(source.slice(nameStart, nameEnd))
                : normalizedWords.join(' ');
            addCandidates(normalizedName, nameStart, nameEnd, false, matchedCandidates);
            let finalWordMatch;
            routineNameWordPattern.lastIndex = 0;
            let wordMatch;
            while ((wordMatch = routineNameWordPattern.exec(sourceWord))) {
                finalWordMatch = wordMatch;
            }
            const expansion = finalWordMatch
                ? routineContractions.get(finalWordMatch[0].toLowerCase())
                : undefined;
            const expandedWords = expansion?.split(' ');
            if (finalWordMatch &&
                expandedWords &&
                definiteArticles.has(expandedWords[expandedWords.length - 1])) {
                const nameWithoutArticle = [
                    source.slice(nameStart, wordStart + finalWordMatch.index),
                    ...expandedWords.slice(0, -1)
                ].join(' ');
                addCandidates(normalizeRoutineName(nameWithoutArticle), nameStart, nameEnd, true, matchedCandidates);
            }
            wordStart = nameEnd;
        }
        if (!searchAnyStart) {
            break;
        }
    }
    return matches.sort((first, second) => first.order - second.order ||
        first.nameStart - second.nameStart);
}
function isIncompatibleSingleLiteralRoutineCandidate(source, statementRange, nameMatch, caller, globalVariables, symbols) {
    const qualifier = findTrailingParentheticalQualifier(source, nameMatch.nameEnd, statementRange.end);
    const argumentEnd = trimRoutineTrailingNameSuffix(source, nameMatch.nameEnd, qualifier?.start ?? statementRange.end, nameMatch.trailingNameSuffix);
    const argument = trimRange(source, nameMatch.nameEnd, argumentEnd);
    const scalarLiteralType = resolveScalarLiteralType(source, argument, symbols);
    if (scalarLiteralType) {
        if (nameMatch.trailingNameSuffix &&
            !nameMatch.trailingNameSuffixMatchLength) {
            return true;
        }
        if (nameMatch.parameters.length !== 1) {
            return true;
        }
        const parameter = nameMatch.parameters[0];
        return getRoutineArgumentTypeDistance(scalarLiteralType, parameter.type.name, symbols) === undefined || !matchesScalarRoutineArgumentNumber(source, argument, parameter, caller, globalVariables, symbols);
    }
    if (nameMatch.parameters.length !== 1) {
        return false;
    }
    return isIncompatibleLiteralRoutineArgument(source, argument, nameMatch.parameters[0].type.name, symbols);
}
function isIncompatibleLiteralRoutineArgument(source, argument, expectedTypeName, symbols) {
    const literal = parseGlobalVariableLiteral(source, argument);
    if (!literal || literal.kind === 'null') {
        return false;
    }
    const inferredTypeName = inferGlobalVariableTypeName(literal);
    return Boolean((!inferredTypeName ||
        getRoutineArgumentTypeDistance(createSyntheticTypeReference(inferredTypeName, argument), expectedTypeName, symbols) === undefined) &&
        getLiteralRoutineArgumentTypeDistance(source, argument, expectedTypeName, symbols) ===
            undefined);
}
function orderRoutineNameMatchesByParameterSpecificity(candidates, symbols) {
    if (candidates.length < 2) {
        return candidates;
    }
    const ordered = [...candidates];
    const groups = new Map();
    for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        if (candidate.parameters.length === 0 ||
            candidate.routine.returnParameter) {
            continue;
        }
        const key = `${candidate.nameEnd}:` +
            `${candidate.trailingNameSuffixMatchLength ?? 0}:` +
            `${candidate.parameters.length}`;
        const group = groups.get(key) ?? [];
        group.push(index);
        groups.set(key, group);
    }
    for (const indexes of groups.values()) {
        // Keep the pairwise specificity ordering bounded for large overload sets.
        if (indexes.length < 2 || indexes.length > 32) {
            continue;
        }
        const edges = indexes.map(() => []);
        const incomingEdges = indexes.map(() => 0);
        for (let first = 0; first < indexes.length; first++) {
            for (let second = 0; second < indexes.length; second++) {
                if (first === second) {
                    continue;
                }
                const firstParameters = candidates[indexes[first]].parameters;
                const secondParameters = candidates[indexes[second]].parameters;
                const distances = firstParameters.map((parameter, parameterIndex) => symbols.getBaseTypeDistance(parameter.type.name, secondParameters[parameterIndex].type.name));
                if (distances.every(distance => distance !== undefined) &&
                    distances.some(distance => distance !== undefined && distance > 0)) {
                    edges[first].push(second);
                    incomingEdges[second]++;
                }
            }
        }
        const remaining = new Set(indexes.map((_, index) => index));
        const sorted = [];
        while (remaining.size > 0) {
            const next = [...remaining].find(index => incomingEdges[index] === 0);
            if (next === undefined) {
                break;
            }
            remaining.delete(next);
            sorted.push(candidates[indexes[next]]);
            for (const target of edges[next]) {
                incomingEdges[target]--;
            }
        }
        if (sorted.length === indexes.length) {
            for (let index = 0; index < indexes.length; index++) {
                ordered[indexes[index]] = sorted[index];
            }
        }
    }
    return ordered;
}
function filterRoutineNameMatchesByKnownArguments(source, statementRange, candidates, caller, globalVariables, symbols, routines) {
    const argumentDataByCandidate = new Map();
    const argumentCountMismatches = new Set();
    for (const candidate of candidates) {
        const qualifier = findTrailingParentheticalQualifier(source, candidate.nameEnd, statementRange.end);
        if (candidate.routine.name.qualifier !== qualifier?.text) {
            continue;
        }
        if (candidate.parameters.length === 0 || candidate.routine.returnParameter) {
            continue;
        }
        const argumentData = getRoutineCandidateArgumentData(source, statementRange, candidate, caller, globalVariables, symbols, routines);
        if (!argumentData) {
            continue;
        }
        if (argumentData.argumentsList.length !== candidate.parameters.length) {
            argumentCountMismatches.add(candidate);
            continue;
        }
        argumentDataByCandidate.set(candidate, argumentData);
    }
    const countCompatibleCandidates = candidates.filter(candidate => !argumentCountMismatches.has(candidate));
    const knownCompatibleArguments = [];
    const incompatibleCandidatesByFirstArgument = new Set();
    const knownFirstArgumentAnchors = new Map();
    const actualTypesByRange = new Map();
    for (const candidate of countCompatibleCandidates) {
        if (candidate.parameters.length < 2 ||
            candidate.routine.returnParameter ||
            candidate.trailingNameSuffix &&
                !candidate.trailingNameSuffixMatchLength) {
            continue;
        }
        const argumentData = argumentDataByCandidate.get(candidate);
        if (!argumentData) {
            continue;
        }
        const seedSeparatorMatch = getRoutineArgumentSeparatorMatch(source, argumentData.argumentsList, candidate.parameters, candidate.routine);
        if (seedSeparatorMatch?.mismatch) {
            continue;
        }
        const actualTypes = argumentData.argumentsList.map((argument, index) => {
            const implicitDefiniteArticle = candidate.implicitDefiniteArticle === true ||
                hasContractedDefiniteArticleBefore(source, argument.start, candidate.nameEnd);
            const expectedTypeName = getGenericListArgumentTypeContext(source, argument, candidate.parameters[index].type.name, symbols);
            const key = `${argument.start}:${argument.end}:` +
                `${implicitDefiniteArticle ? 1 : 0}` +
                `${expectedTypeName ? `:${normalizeTypeName(expectedTypeName)}` : ''}`;
            if (!actualTypesByRange.has(key)) {
                let actualType = getKnownRoutineArgumentType(source, argument, caller, globalVariables, symbols, routines, implicitDefiniteArticle);
                if (expectedTypeName &&
                    (!actualType ||
                        getRoutineArgumentTypeDistance(actualType.type, expectedTypeName, symbols) === undefined)) {
                    actualType = getKnownRoutineArgumentType(source, argument, caller, globalVariables, symbols, routines, implicitDefiniteArticle, expectedTypeName);
                }
                actualTypesByRange.set(key, actualType ?? null);
            }
            return actualTypesByRange.get(key) ?? null;
        });
        const firstArgumentType = actualTypes[0];
        if (firstArgumentType) {
            const firstArgument = argumentData.argumentsList[0];
            if (!isKnownRoutineArgumentCompatible(source, firstArgument, firstArgumentType, candidate.parameters[0].type.name, symbols)) {
                incompatibleCandidatesByFirstArgument.add(candidate);
                continue;
            }
            if (!knownFirstArgumentAnchors.has(candidate.nameEnd)) {
                knownFirstArgumentAnchors.set(candidate.nameEnd, {
                    range: firstArgument,
                    type: firstArgumentType
                });
            }
            else if (knownFirstArgumentAnchors.get(candidate.nameEnd)?.type.type.normalizedName !==
                firstArgumentType.type.normalizedName) {
                knownFirstArgumentAnchors.set(candidate.nameEnd, null);
            }
        }
        if (!actualTypes.every((type) => type !== null)) {
            continue;
        }
        if (actualTypes.some((type, index) => !isKnownRoutineArgumentCompatible(source, argumentData.argumentsList[index], type, candidate.parameters[index].type.name, symbols))) {
            continue;
        }
        knownCompatibleArguments.push({
            nameMatch: candidate,
            argumentEnd: argumentData.argumentEnd,
            argumentsList: argumentData.argumentsList,
            actualTypes
        });
    }
    for (const [nameEnd, anchor] of knownFirstArgumentAnchors) {
        if (!anchor) {
            continue;
        }
        for (const candidate of countCompatibleCandidates) {
            if (incompatibleCandidatesByFirstArgument.has(candidate) ||
                candidate.parameters.length === 0 ||
                candidate.routine.returnParameter ||
                candidate.nameEnd !== nameEnd) {
                continue;
            }
            if (!isKnownRoutineArgumentCompatible(source, anchor.range, anchor.type, candidate.parameters[0].type.name, symbols)) {
                incompatibleCandidatesByFirstArgument.add(candidate);
            }
        }
    }
    if (knownCompatibleArguments.length === 0) {
        if (activeRoutineResolutionProfileCounters?.currentCall) {
            activeRoutineResolutionProfileCounters.currentCall
                .candidatesRejectedByArgumentCount += argumentCountMismatches.size;
            activeRoutineResolutionProfileCounters.currentCall
                .candidatesRejectedByTypeCompatibility +=
                incompatibleCandidatesByFirstArgument.size;
        }
        return countCompatibleCandidates.filter(candidate => !incompatibleCandidatesByFirstArgument.has(candidate));
    }
    if (activeRoutineResolutionProfileCounters?.currentCall) {
        activeRoutineResolutionProfileCounters.currentCall
            .candidatesRejectedByArgumentCount += argumentCountMismatches.size;
        activeRoutineResolutionProfileCounters.currentCall
            .candidatesRejectedByTypeCompatibility +=
            incompatibleCandidatesByFirstArgument.size;
    }
    const separatorMismatches = new Set();
    const incompatibleCandidates = new Set();
    const compatibleCandidates = new Set();
    for (const knownArguments of knownCompatibleArguments) {
        for (const candidate of countCompatibleCandidates) {
            if (incompatibleCandidatesByFirstArgument.has(candidate) ||
                candidate.nameEnd !== knownArguments.nameMatch.nameEnd ||
                candidate.routine.returnParameter) {
                continue;
            }
            const qualifier = findTrailingParentheticalQualifier(source, candidate.nameEnd, statementRange.end);
            if (candidate.routine.name.qualifier !== qualifier?.text) {
                continue;
            }
            const argumentData = argumentDataByCandidate.get(candidate);
            if (!argumentData ||
                argumentData.argumentEnd !== knownArguments.argumentEnd ||
                !areRoutineArgumentRangesEqual(argumentData.argumentsList, knownArguments.argumentsList)) {
                continue;
            }
            const separatorMatch = getRoutineArgumentSeparatorMatch(source, argumentData.argumentsList, candidate.parameters, candidate.routine);
            if (separatorMatch?.mismatch &&
                argumentData.argumentsList.slice(1).some(argument => isScalarRoutineLiteral(source, argument))) {
                separatorMismatches.add(candidate);
                continue;
            }
            if (knownArguments.actualTypes.some((type, index) => !isKnownRoutineArgumentCompatible(source, argumentData.argumentsList[index], type, candidate.parameters[index].type.name, symbols))) {
                incompatibleCandidates.add(candidate);
            }
            else {
                compatibleCandidates.add(candidate);
            }
        }
    }
    if (activeRoutineResolutionProfileCounters?.currentCall) {
        activeRoutineResolutionProfileCounters.currentCall
            .candidatesRejectedBySeparatorMismatch +=
            [...separatorMismatches].filter(candidate => !compatibleCandidates.has(candidate)).length;
        activeRoutineResolutionProfileCounters.currentCall
            .candidatesRejectedByTypeCompatibility +=
            [...incompatibleCandidates].filter(candidate => !compatibleCandidates.has(candidate)).length;
    }
    return countCompatibleCandidates.filter(candidate => !incompatibleCandidatesByFirstArgument.has(candidate) &&
        (compatibleCandidates.has(candidate) ||
            !separatorMismatches.has(candidate) &&
                !incompatibleCandidates.has(candidate)));
}
function getRoutineCandidateArgumentData(source, statementRange, candidate, caller, globalVariables, symbols, routines) {
    const qualifier = findTrailingParentheticalQualifier(source, candidate.nameEnd, statementRange.end);
    if (candidate.routine.name.qualifier !== qualifier?.text) {
        return undefined;
    }
    const argumentEnd = trimRoutineTrailingNameSuffix(source, candidate.nameEnd, qualifier?.start ?? statementRange.end, candidate.trailingNameSuffix);
    const argumentRange = trimRange(source, candidate.nameEnd, argumentEnd);
    const localVariable = parseLocalVariableDeclaration(source, argumentRange, symbols);
    const localVariablesByArgument = new Map();
    let argumentsList;
    if (localVariable?.inputArgumentRange) {
        const precedingArgumentsRange = trimTrailingWord(source, trimRange(source, argumentRange.start, localVariable.range.start), 'to');
        argumentsList = [
            ...splitRoutineArguments(source, precedingArgumentsRange).filter(argument => normalizeTypeName(source.slice(argument.start, argument.end)) !== 'to'),
            localVariable.name.range,
            localVariable.inputArgumentRange
        ];
        localVariablesByArgument.set(argumentsList.length - 2, localVariable);
    }
    else {
        argumentsList = splitRoutineArguments(source, argumentRange);
    }
    const separatedArguments = splitRoutineArgumentsUsingParameterSeparators(source, argumentRange, candidate.parameters, candidate.routine);
    if (separatedArguments) {
        argumentsList = separatedArguments;
    }
    if (argumentsList.length < candidate.parameters.length &&
        localVariablesByArgument.size === 0) {
        argumentsList = splitScalarRoutineArguments(source, argumentsList, candidate.parameters, caller, globalVariables, symbols, routines);
    }
    argumentsList = trimScalarRoutineArgumentPrefixes(source, argumentsList, candidate.parameters, symbols);
    return { argumentEnd, argumentsList };
}
function areRoutineArgumentRangesEqual(first, second) {
    return first.length === second.length &&
        first.every((range, index) => range.start === second[index].start &&
            range.end === second[index].end);
}
function getKnownRoutineArgumentType(source, argument, caller, globalVariables, symbols, routines, implicitDefiniteArticle, expectedTypeName) {
    if (isSimpleDefiniteArticleRoutineVariableArgument(source, argument, caller, globalVariables)) {
        const article = readWord(source, argument.start, argument.end);
        if (article) {
            const variableName = normalizeTypeName(source.slice(article.end, argument.end));
            const variableType = resolveVariableType(caller, globalVariables, variableName);
            if (variableType) {
                return { type: variableType };
            }
        }
    }
    const scalarType = resolveScalarLiteralType(source, argument, symbols);
    if (scalarType) {
        return { type: scalarType };
    }
    const literal = parseGlobalVariableLiteral(source, argument);
    const literalTypeName = literal
        ? inferGlobalVariableTypeName(literal)
        : undefined;
    if (literalTypeName) {
        return {
            type: createSyntheticTypeReference(literalTypeName, argument)
        };
    }
    const parsedExpression = parseRoutineExpression(source, argument, []);
    if (parsedExpression?.kind === 'unary') {
        return getKnownRoutineArgumentType(source, parsedExpression.operand.range, caller, globalVariables, symbols, routines, implicitDefiniteArticle, expectedTypeName);
    }
    if (parsedExpression?.kind === 'binary') {
        if (parsedExpression.left.kind === 'unary') {
            return getKnownRoutineArgumentType(source, parsedExpression.left.operand.range, caller, globalVariables, symbols, routines, implicitDefiniteArticle, expectedTypeName);
        }
        return undefined;
    }
    if (parsedExpression && parsedExpression.kind !== 'operand') {
        return undefined;
    }
    const directType = resolveIndefiniteTypeArgument(source, argument, symbols);
    if (directType) {
        return { type: directType };
    }
    const directVariableName = normalizeTypeName(source.slice(argument.start, argument.end));
    if (findRoutineVariable(caller, directVariableName) ||
        findGlobalVariable(globalVariables, directVariableName)) {
        const variableType = resolveVariableType(caller, globalVariables, directVariableName);
        if (variableType) {
            return { type: variableType };
        }
    }
    if (findStructureAccessMarkers(source, argument).length === 0) {
        return undefined;
    }
    const argumentType = resolveRoutineArgumentType(source, argument, caller, globalVariables, symbols, [], routines, [], [], implicitDefiniteArticle, undefined, expectedTypeName);
    return argumentType ? { type: argumentType } : undefined;
}
function isKnownRoutineArgumentCompatible(source, argument, actualType, expectedTypeName, symbols) {
    return getRoutineArgumentTypeDistance(actualType.type, expectedTypeName, symbols) !== undefined ||
        getLiteralRoutineArgumentTypeDistance(source, argument, expectedTypeName, symbols) !== undefined;
}
function isSimpleDefiniteArticleRoutineVariableArgument(source, argument, caller, globalVariables) {
    const article = readWord(source, argument.start, argument.end);
    if (!article || !definiteArticles.has(article.value.toLowerCase())) {
        return false;
    }
    const variableName = normalizeTypeName(source.slice(article.end, argument.end));
    return Boolean(variableName &&
        (findRoutineVariable(caller, variableName) ||
            findGlobalVariable(globalVariables, variableName)));
}
function canStopRoutineCandidateSearchAfterExactTypeMatch(source, statementRange, candidates, candidateIndex, selected, argumentEnd, argumentsList, actualTypes, symbols) {
    if (selected.parameters.length !== argumentsList.length) {
        return false;
    }
    for (let index = candidateIndex + 1; index < candidates.length; index++) {
        const candidate = candidates[index];
        if (candidate.nameEnd < selected.nameEnd) {
            break;
        }
        if (candidate.nameEnd !== selected.nameEnd ||
            candidate.parameters.length !== argumentsList.length ||
            candidate.routine.returnParameter) {
            return false;
        }
        const qualifier = findTrailingParentheticalQualifier(source, candidate.nameEnd, statementRange.end);
        const candidateArgumentEnd = trimRoutineTrailingNameSuffix(source, candidate.nameEnd, qualifier?.start ?? statementRange.end, candidate.trailingNameSuffix);
        if (candidateArgumentEnd !== argumentEnd) {
            return false;
        }
        const candidateArgumentRange = trimRange(source, candidate.nameEnd, candidateArgumentEnd);
        let candidateArguments;
        if (argumentsList.length === 1) {
            candidateArguments = [candidateArgumentRange];
        }
        else {
            const rawArguments = splitRoutineArguments(source, candidateArgumentRange);
            if (rawArguments.length !== candidate.parameters.length) {
                return false;
            }
            const parameterSeparatedArguments = splitRoutineArgumentsUsingParameterSeparators(source, candidateArgumentRange, candidate.parameters, candidate.routine);
            candidateArguments = trimScalarRoutineArgumentPrefixes(source, parameterSeparatedArguments ?? rawArguments, candidate.parameters, symbols);
        }
        if (candidateArguments.length !== argumentsList.length ||
            candidateArguments.some((argument, argumentIndex) => argument.start !== argumentsList[argumentIndex].start ||
                argument.end !== argumentsList[argumentIndex].end)) {
            return false;
        }
        let candidateDistance = 0;
        let selectedIsAtLeastAsSpecific = true;
        let candidateIsCompatible = true;
        for (let argumentIndex = 0; argumentIndex < argumentsList.length; argumentIndex++) {
            const expectedType = candidate.parameters[argumentIndex].type.name;
            const distance = getRoutineArgumentTypeDistance(actualTypes[argumentIndex], expectedType, symbols);
            if (distance === undefined) {
                candidateIsCompatible = false;
                break;
            }
            if (distance < 0) {
                return false;
            }
            candidateDistance += distance;
            if (symbols.getBaseTypeDistance(selected.parameters[argumentIndex].type.name, expectedType) === undefined) {
                selectedIsAtLeastAsSpecific = false;
            }
        }
        if (!candidateIsCompatible) {
            continue;
        }
        if (candidateDistance === 0 && !selectedIsAtLeastAsSpecific) {
            return false;
        }
    }
    return true;
}
function splitRoutineArguments(source, range) {
    if (!activeRoutineResolutionProfileCounters) {
        return splitRoutineArgumentsCore(source, range);
    }
    return profileRoutineResolutionHelper('splitRoutineArguments', range, () => splitRoutineArgumentsCore(source, range));
}
function splitRoutineArgumentsCore(source, range) {
    const argumentsList = [];
    let argumentStart = range.start;
    const words = /\p{L}+/gu;
    const quotedRanges = findQuotedRanges(source, range);
    let quotedRangeIndex = 0;
    let scopeQuoteIndex = 0;
    let scopeScanIndex = range.start;
    let parenthesisDepth = 0;
    let previousWord = '';
    let previousWordEnd = range.start;
    let followsTypeCast = false;
    words.lastIndex = range.start;
    let match;
    while ((match = words.exec(source)) && match.index < range.end) {
        while (scopeScanIndex < match.index) {
            while (scopeQuoteIndex < quotedRanges.length &&
                quotedRanges[scopeQuoteIndex].end <= scopeScanIndex) {
                scopeQuoteIndex++;
            }
            const scopeQuote = quotedRanges[scopeQuoteIndex];
            if (scopeQuote && scopeScanIndex >= scopeQuote.start) {
                scopeScanIndex = scopeQuote.end;
                scopeQuoteIndex++;
                continue;
            }
            if (source[scopeScanIndex] === '(') {
                parenthesisDepth++;
            }
            else if (source[scopeScanIndex] === ')' && parenthesisDepth > 0) {
                parenthesisDepth--;
            }
            scopeScanIndex++;
        }
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= match.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange && match.index >= quotedRange.start && match.index < quotedRange.end) {
            words.lastIndex = quotedRange.end;
            continue;
        }
        const wordEnd = match.index + match[0].length;
        if (parenthesisDepth !== 0) {
            previousWord = '';
            previousWordEnd = wordEnd;
            continue;
        }
        const word = match[0].toLowerCase();
        let separatedByWhitespace = previousWordEnd < match.index;
        for (let index = previousWordEnd; separatedByWhitespace && index < match.index; index++) {
            separatedByWhitespace = /\s/u.test(source[index]);
        }
        if (separatedByWhitespace &&
            previousWord === ('as') || previousWord === ('like')) {
            followsTypeCast = true;
        }
        const contractionPreposition = getRoutineContractionFirstWord(word);
        if (followsTypeCast &&
            (word === 'in' || contractionPreposition === 'in')) {
            previousWord = word;
            previousWordEnd = wordEnd;
            continue;
        }
        if (separatedByWhitespace &&
            (word === 'of' && previousWord === 'then' ||
                word === 'with' && previousWord === 'then')) {
            continue;
        }
        if (separatedByWhitespace &&
            previousWord === 'divided' &&
            (word === 'by' || getRoutineContractionFirstWord(word) === 'by')) {
            previousWord = word;
            previousWordEnd = wordEnd;
            continue;
        }
        const isArgumentSeparator = reservedIdentifierWords.has(word);
        if (!isArgumentSeparator ||
            word === 'then' ||
            isWordCharacter(match.index > range.start ? source[match.index - 1] : '') ||
            isWordCharacter(wordEnd < range.end ? source[wordEnd] : '') &&
                separatedByWhitespace &&
                (previousWord === 'as' || previousWord === 'like')) {
            previousWord = word;
            previousWordEnd = wordEnd;
            continue;
        }
        const nextStart = skipWhitespace(source, wordEnd, range.end);
        if (nextStart >= range.end) {
            previousWord = word;
            previousWordEnd = wordEnd;
            continue;
        }
        if (!conjunctions.has(word)) {
            const nextArticle = readWord(source, nextStart, range.end);
            const nextArgumentStartsWithLiteral = isRoutineArgumentLiteralStart(source, nextStart);
            const contraction = routineContractions.get(word);
            const contractionExpansionLastWord = contraction
                ? contraction.slice(contraction.lastIndexOf(' ') + 1)
                : undefined;
            const hasContractedDefiniteArticle = Boolean(contractionExpansionLastWord &&
                ['the'].includes(contractionExpansionLastWord));
            if ((!nextArticle ||
                !definiteArticles.has(nextArticle.value.toLowerCase()) &&
                    !indefiniteArticles.has(nextArticle.value.toLowerCase()) &&
                    !hasContractedDefiniteArticle) &&
                !nextArgumentStartsWithLiteral) {
                previousWord = word;
                previousWordEnd = wordEnd;
                continue;
            }
        }
        argumentsList.push(trimRange(source, argumentStart, match.index));
        argumentStart = nextStart;
        previousWord = word;
        previousWordEnd = wordEnd;
    }
    argumentsList.push(trimRange(source, argumentStart, range.end));
    return argumentsList.filter(argument => argument.start < argument.end);
}
function hasContractedDefiniteArticleBefore(source, argumentStart, rangeStart) {
    const precedingText = source.slice(rangeStart, argumentStart).trimEnd();
    const precedingWord = /([\p{L}]+)$/u.exec(precedingText)?.[1];
    if (!precedingWord) {
        return false;
    }
    const expansion = routineContractions.get(precedingWord.toLowerCase())?.split(' ');
    return Boolean(expansion && ['the'].includes(expansion[expansion.length - 1]));
}
function resolveRoutineArgumentType(source, argument, caller, globalVariables, symbols, fieldAccesses = [], routines = [], computedFieldAccesses = [], variableAccesses = [], implicitDefiniteArticle = false, diagnostics, expectedTypeName) {
    recordRoutineArgumentTypeCacheMetrics(metrics => {
        metrics.inferenceCalls++;
    });
    if (!activeRoutineResolutionProfileCounters) {
        return resolveRoutineArgumentTypeCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, expectedTypeName);
    }
    return profileRoutineResolutionHelper('resolveRoutineArgumentType', argument, () => resolveRoutineArgumentTypeCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, expectedTypeName));
}
function recordRoutineArgumentTypeCacheMetrics(update) {
    const counters = activeRoutineResolutionProfileCounters;
    if (!counters) {
        return;
    }
    update(counters.argumentTypeCache);
    if (counters.currentCall) {
        update(counters.currentCall.argumentTypeCache);
    }
}
function cloneCachedTypeReference(type) {
    return {
        ...type,
        range: { ...type.range }
    };
}
function cloneCachedRoutineFieldAccess(access) {
    return {
        ...access,
        reference: cloneCachedTypeReference(access.reference)
    };
}
function cloneCachedRoutineVariableAccess(access) {
    return {
        ...access,
        reference: cloneCachedTypeReference(access.reference),
        type: cloneCachedTypeReference(access.type)
    };
}
function cloneCachedRoutineComputedFieldAccess(access) {
    return {
        ...access,
        reference: cloneCachedTypeReference(access.reference)
    };
}
function cloneCachedDiagnostic(diagnostic) {
    return {
        ...diagnostic,
        range: { ...diagnostic.range }
    };
}
function resolveRoutineArgumentTypeWithCache(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, cache, expectedTypeName) {
    const profiling = Boolean(activeRoutineResolutionProfileCounters);
    const cacheStartedAt = cache && profiling ? node_perf_hooks_1.performance.now() : 0;
    const expectedTypeKey = expectedTypeName
        ? `:${normalizeTypeName(expectedTypeName)}`
        : '';
    const cacheKey = `${argument.start}:${argument.end}:${implicitDefiniteArticle ? 1 : 0}` +
        expectedTypeKey;
    let lookupMs = 0;
    if (cache) {
        const hasCachedResolution = cache.has(cacheKey);
        const cachedResolution = hasCachedResolution
            ? cache.get(cacheKey)
            : undefined;
        lookupMs = profiling ? node_perf_hooks_1.performance.now() - cacheStartedAt : 0;
        if (hasCachedResolution) {
            if (!cachedResolution) {
                throw new Error('Routine argument type cache entry is missing.');
            }
            recordRoutineArgumentTypeCacheMetrics(metrics => {
                metrics.hits++;
            });
            const replayStartedAt = profiling ? node_perf_hooks_1.performance.now() : 0;
            fieldAccesses.push(...cachedResolution.fieldAccesses.map(cloneCachedRoutineFieldAccess));
            variableAccesses.push(...cachedResolution.variableAccesses.map(cloneCachedRoutineVariableAccess));
            computedFieldAccesses.push(...cachedResolution.computedFieldAccesses.map(cloneCachedRoutineComputedFieldAccess));
            let replayedDiagnostics = 0;
            if (diagnostics) {
                for (const diagnostic of cachedResolution.diagnostics) {
                    if (!diagnostics.some(existing => existing.message === diagnostic.message &&
                        existing.range.start === diagnostic.range.start &&
                        existing.range.end === diagnostic.range.end)) {
                        diagnostics.push(cloneCachedDiagnostic(diagnostic));
                        replayedDiagnostics++;
                    }
                }
            }
            const replayMs = profiling ? node_perf_hooks_1.performance.now() - replayStartedAt : 0;
            if (profiling) {
                recordRoutineArgumentTypeCacheMetrics(metrics => {
                    metrics.cacheTimeMs += lookupMs + replayMs;
                    metrics.effectReplayMs += replayMs;
                    metrics.replayedFieldAccesses +=
                        cachedResolution.fieldAccesses.length;
                    metrics.replayedVariableAccesses +=
                        cachedResolution.variableAccesses.length;
                    metrics.replayedComputedFieldAccesses +=
                        cachedResolution.computedFieldAccesses.length;
                    metrics.replayedDiagnostics += replayedDiagnostics;
                });
            }
            return cachedResolution.type
                ? cloneCachedTypeReference(cachedResolution.type)
                : undefined;
        }
        recordRoutineArgumentTypeCacheMetrics(metrics => {
            metrics.misses++;
        });
    }
    const fieldAccessCount = fieldAccesses.length;
    const variableAccessCount = variableAccesses.length;
    const computedFieldAccessCount = computedFieldAccesses.length;
    const diagnosticCount = diagnostics?.length ?? 0;
    const type = resolveRoutineArgumentType(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, expectedTypeName);
    if (cache) {
        const storeStartedAt = profiling ? node_perf_hooks_1.performance.now() : 0;
        cache.set(cacheKey, {
            type: type ? cloneCachedTypeReference(type) : undefined,
            fieldAccesses: fieldAccesses
                .slice(fieldAccessCount)
                .map(cloneCachedRoutineFieldAccess),
            variableAccesses: variableAccesses
                .slice(variableAccessCount)
                .map(cloneCachedRoutineVariableAccess),
            computedFieldAccesses: computedFieldAccesses
                .slice(computedFieldAccessCount)
                .map(cloneCachedRoutineComputedFieldAccess),
            diagnostics: diagnostics?.slice(diagnosticCount)
                .map(cloneCachedDiagnostic) ?? []
        });
        if (profiling) {
            recordRoutineArgumentTypeCacheMetrics(metrics => {
                metrics.cacheTimeMs +=
                    lookupMs + node_perf_hooks_1.performance.now() - storeStartedAt;
            });
        }
    }
    return type;
}
function resolveRoutineArgumentTypeForParameter(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, cache, expectedTypeName) {
    const expectedTypeContext = getGenericListArgumentTypeContext(source, argument, expectedTypeName, symbols) ?? expectedTypeName;
    if (!expectedTypeContext) {
        return resolveRoutineArgumentTypeWithCache(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, cache);
    }
    const fieldAccessCount = fieldAccesses.length;
    const variableAccessCount = variableAccesses.length;
    const computedFieldAccessCount = computedFieldAccesses.length;
    const diagnosticCount = diagnostics?.length ?? 0;
    const type = resolveRoutineArgumentTypeWithCache(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, cache);
    const hasAmbiguousFieldDiagnostic = diagnostics?.slice(diagnosticCount).some(diagnostic => diagnostic.message.startsWith('Ambiguous structure field access') &&
        diagnostic.range.start >= argument.start &&
        diagnostic.range.end <= argument.end);
    if (type &&
        getRoutineArgumentTypeDistance(type, expectedTypeContext, symbols) !==
            undefined &&
        !hasAmbiguousFieldDiagnostic) {
        return type;
    }
    fieldAccesses.length = fieldAccessCount;
    variableAccesses.length = variableAccessCount;
    computedFieldAccesses.length = computedFieldAccessCount;
    if (diagnostics) {
        diagnostics.length = diagnosticCount;
    }
    return resolveRoutineArgumentTypeWithCache(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, cache, expectedTypeContext);
}
function resolveRoutineArgumentTypeCore(source, argument, caller, globalVariables, symbols, fieldAccesses = [], routines = [], computedFieldAccesses = [], variableAccesses = [], implicitDefiniteArticle = false, diagnostics, expectedTypeName) {
    const cast = parseTypeCast(source, argument, symbols);
    if (cast) {
        const originalType = resolveRoutineArgumentType(source, cast.valueRange, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, expectedTypeName);
        return originalType ? cast.type : undefined;
    }
    const typeOperatorArgument = resolveTypeOperatorArgument(source, argument, symbols);
    if (typeOperatorArgument) {
        return typeOperatorArgument.valueType;
    }
    const fieldAccessType = resolveStructureFieldAccess(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, expectedTypeName);
    if (fieldAccessType) {
        return fieldAccessType;
    }
    const scalarLiteralType = resolveScalarLiteralType(source, argument, symbols);
    if (scalarLiteralType) {
        return scalarLiteralType;
    }
    const booleanLiteral = normalizeTypeName(source.slice(argument.start, argument.end));
    if ((booleanLiteral === 'yes' || booleanLiteral === 'no') &&
        symbols.lookup('flag')) {
        return createSyntheticTypeReference('flag', argument);
    }
    const literal = parseGlobalVariableLiteral(source, argument);
    if (literal) {
        if (literal.kind === 'null') {
            return {
                name: 'nil',
                normalizedName: 'nil',
                range: argument
            };
        }
        const name = inferGlobalVariableTypeName(literal);
        if (!name) {
            return undefined;
        }
        return { name, normalizedName: normalizeTypeName(name), range: argument };
    }
    const firstWord = readWord(source, argument.start, argument.end);
    if (firstWord &&
        (implicitDefiniteArticle ||
            definiteArticles.has(firstWord.value.toLowerCase()) ||
            ['the'].includes(firstWord.value.toLowerCase()))) {
        const hasDefiniteArticle = !implicitDefiniteArticle ||
            definiteArticles.has(firstWord.value.toLowerCase());
        const variableRange = trimRange(source, hasDefiniteArticle ? firstWord.end : argument.start, argument.end);
        const variableName = normalizeTypeName(source.slice(variableRange.start, variableRange.end));
        const computedFieldOwner = findComputedFieldOwner(caller, variableName);
        const localVariable = findRoutineVariableWithComputedFieldPriority(caller, variableName);
        const globalVariable = findGlobalVariableWithComputedFieldPriority(caller, globalVariables, variableName);
        if (localVariable) {
            variableAccesses.push({
                reference: createTypeReference(source, variableRange),
                type: localVariable.type,
                scope: caller.range.start
            });
        }
        else if (globalVariable?.typeName) {
            variableAccesses.push({
                reference: createTypeReference(source, variableRange),
                type: createSyntheticTypeReference(globalVariable.typeName, argument)
            });
        }
        return localVariable?.type ??
            (globalVariable?.typeName
                ? createSyntheticTypeReference(globalVariable.typeName, globalVariable.type?.range ?? globalVariable.declaration.name.range)
                : undefined) ??
            computedFieldOwner;
    }
    return resolveIndefiniteTypeArgument(source, argument, symbols);
}
function resolveIndefiniteTypeArgument(source, argument, symbols) {
    const article = readWord(source, argument.start, argument.end);
    if (!article || !indefiniteArticles.has(article.value.toLowerCase())) {
        return undefined;
    }
    let typeRange = trimRange(source, article.end, argument.end);
    if (typeRange.start === typeRange.end) {
        return undefined;
    }
    let type = symbols.lookup(source.slice(typeRange.start, typeRange.end));
    if (!type) {
        const suffixType = findTypeSuffix(source, typeRange, symbols);
        if (suffixType) {
            return suffixType;
        }
    }
    if (!type) {
        const modifier = readWord(source, typeRange.start, typeRange.end);
        if (modifier &&
            ['the'].includes(modifier.value.toLowerCase())) {
            typeRange = trimRange(source, modifier.end, typeRange.end);
            type = symbols.lookup(source.slice(typeRange.start, typeRange.end));
        }
    }
    return type
        ? createSyntheticTypeReference(type.name, typeRange)
        : undefined;
}
function resolveTypeOperatorArgument(source, argument, symbols) {
    const possessiveText = source.slice(argument.start, argument.end);
    const scalarPossessiveOperator = /(?:['’]s\b|(?<=s)['’])\s+(magnitude|whereabouts|target)\s*$/iu.exec(possessiveText);
    if (scalarPossessiveOperator) {
        const ownerRange = trimRange(source, argument.start, argument.start + scalarPossessiveOperator.index);
        const scalarLiteralType = resolveScalarLiteralType(source, ownerRange, symbols);
        const numericLiteral = parseGlobalVariableLiteral(source, ownerRange);
        const numericLiteralTypeName = numericLiteral &&
            ['integer', 'fraction', 'mixed'].includes(numericLiteral.kind)
            ? inferGlobalVariableTypeName(numericLiteral)
            : undefined;
        const numericLiteralType = numericLiteral &&
            numericLiteralTypeName
            ? createSyntheticTypeReference(numericLiteralTypeName, ownerRange)
            : undefined;
        const operandType = scalarLiteralType ?? numericLiteralType;
        const valueType = operandType
            ? resolveTypeOperator(scalarPossessiveOperator[1].toLowerCase(), operandType, symbols)
            : undefined;
        if (operandType && valueType) {
            return {
                operandType,
                valueType,
                isNumericLiteral: numericLiteralType !== undefined
            };
        }
    }
    const firstWord = readWord(source, argument.start, argument.end);
    if (firstWord &&
        indefiniteArticles.has(firstWord.value.toLowerCase())) {
        const possessiveText = source.slice(firstWord.end, argument.end);
        const possessiveOperator = /(?:['’]s\b|(?<=s)['’])\s+(magnitude|whereabouts|target)\s*$/iu.exec(possessiveText);
        if (possessiveOperator) {
            const ownerRange = trimRange(source, firstWord.end, firstWord.end + possessiveOperator.index);
            const owner = symbols.lookup(source.slice(ownerRange.start, ownerRange.end));
            const operator = possessiveOperator[1].toLowerCase();
            const operandType = owner
                ? createTypeReference(source, ownerRange)
                : undefined;
            const valueType = operandType
                ? resolveTypeOperator(operator, operandType, symbols)
                : undefined;
            if (operandType && valueType) {
                return { operandType, valueType };
            }
        }
    }
    const operatorStart = firstWord &&
        definiteArticles.has(firstWord.value.toLowerCase())
        ? firstWord.end
        : argument.start;
    const operator = readWord(source, operatorStart, argument.end);
    const operatorName = operator?.value.toLowerCase();
    if (!operator ||
        !operatorName ||
        !['magnitude', 'whereabouts', 'target'].includes(operatorName)) {
        return undefined;
    }
    const separator = readWord(source, skipWhitespace(source, operator.end, argument.end), argument.end);
    if (!separator) {
        return undefined;
    }
    const separatorName = separator.value.toLowerCase();
    let typeStart;
    if (getRoutineContractionFirstWord(separatorName) === 'of') {
        typeStart = separator.end;
    }
    else if (separatorName === 'of') {
        const article = readWord(source, separator.end, argument.end);
        typeStart = article &&
            articles.has(article.value.toLowerCase())
            ? article.end
            : separator.end;
    }
    else {
        return undefined;
    }
    const typeRange = trimRange(source, typeStart, argument.end);
    const type = symbols.lookup(source.slice(typeRange.start, typeRange.end));
    if (!type) {
        return undefined;
    }
    const operandType = createTypeReference(source, typeRange);
    const valueType = resolveTypeOperator(operatorName, operandType, symbols);
    return valueType ? { operandType, valueType } : undefined;
}
function resolveScalarRoutineArgumentType(source, argument, expectedType, symbols) {
    const expectedSymbol = symbols.lookup(expectedType.name);
    if (!expectedSymbol?.isScalar &&
        !isNumericRoutineParameterType(expectedType.name, symbols)) {
        return undefined;
    }
    const actualType = resolveScalarLiteralType(source, argument, symbols);
    return actualType &&
        getRoutineArgumentTypeDistance(actualType, expectedType.name, symbols) !== undefined
        ? actualType
        : undefined;
}
function isNumericRoutineParameterType(typeName, symbols) {
    return ['byte', 'number', 'fraction', 'ratio'].some(numericType => symbols.getBaseTypeDistance(typeName, numericType) !== undefined);
}
function resolveScalarLiteralType(source, argument, symbols) {
    const text = source.slice(argument.start, argument.end);
    const literalMatch = /^([+-]?\d+(?:[+-][+-]?\d+\/[+-]?\d+|\/[+-]?\d+)?)(\s+)([\s\S]+)$/u.exec(text);
    if (!literalMatch) {
        return undefined;
    }
    const literalEnd = argument.start + literalMatch[1].length;
    const literal = parseGlobalVariableLiteral(source, {
        start: argument.start,
        end: literalEnd
    });
    if (!literal || !['integer', 'fraction', 'ratio', 'mixed'].includes(literal.kind)) {
        return undefined;
    }
    const typeRange = trimRange(source, literalEnd + literalMatch[2].length, argument.end);
    const actualType = symbols.lookup(source.slice(typeRange.start, typeRange.end));
    if (!actualType ||
        !actualType.isScalar ||
        ![
            actualType.normalizedName,
            normalizeTypeName(actualType.pluralName)
        ].includes(normalizeTypeName(source.slice(typeRange.start, typeRange.end)))) {
        return undefined;
    }
    return createTypeReference(source, typeRange);
}
function parseTypeCast(source, argument, symbols) {
    const marker = /\b(?:as|like)\b/iu.exec(source.slice(argument.start, argument.end));
    if (!marker) {
        return undefined;
    }
    const markerStart = argument.start + marker.index;
    const valueRange = trimRange(source, argument.start, markerStart);
    const typeRange = trimRange(source, markerStart + marker[0].length, argument.end);
    const article = readWord(source, typeRange.start, typeRange.end);
    if (valueRange.start === valueRange.end ||
        !article ||
        !indefiniteArticles.has(article.value.toLowerCase())) {
        return undefined;
    }
    const typeNameRange = trimTypeCastNameAtPreposition(source, trimRange(source, article.end, typeRange.end));
    if (typeNameRange.start === typeNameRange.end) {
        return undefined;
    }
    const type = symbols.lookup(source.slice(typeNameRange.start, typeNameRange.end));
    if (!type) {
        return undefined;
    }
    return {
        valueRange,
        type: createTypeReference(source, typeNameRange)
    };
}
function trimTypeCastNameAtPreposition(source, typeName) {
    const words = /\p{L}+/gu;
    words.lastIndex = typeName.start;
    let match;
    while ((match = words.exec(source)) && match.index < typeName.end) {
        const word = match[0].toLowerCase();
        const contractionPreposition = getRoutineContractionFirstWord(word);
        if (word === 'em' || contractionPreposition === 'em') {
            return trimRange(source, typeName.start, match.index);
        }
    }
    return typeName;
}
function resolveStructureFieldAccess(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses = [], diagnostics, expectedTypeName) {
    if (!activeRoutineResolutionProfileCounters) {
        return resolveStructureFieldAccessCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, expectedTypeName);
    }
    return profileRoutineResolutionHelper('resolveStructureFieldAccess', argument, () => resolveStructureFieldAccessCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, expectedTypeName));
}
function resolveStructureFieldAccessCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses = [], diagnostics, expectedTypeName) {
    const segments = [];
    const accessMarkers = findStructureAccessMarkers(source, argument);
    if (accessMarkers.length === 0) {
        return undefined;
    }
    let segmentStart = argument.start;
    for (const marker of accessMarkers) {
        segments.push(trimRange(source, segmentStart, marker.start));
        segmentStart = marker.end;
    }
    segments.push(trimRange(source, segmentStart, argument.end));
    if (segments.some(segment => segment.start === segment.end)) {
        return undefined;
    }
    const firstArticle = readWord(source, segments[0].start, segments[0].end);
    const firstArticleWord = firstArticle?.value.toLowerCase();
    const ownerArticle = firstArticleWord && articles.has(firstArticleWord)
        ? firstArticle
        : undefined;
    const fieldRanges = segments.slice(1);
    const rootRange = segments[0];
    const rootNameRange = ownerArticle
        ? trimRange(source, ownerArticle.end, rootRange.end)
        : rootRange;
    const rootName = normalizeTypeName(source.slice(rootNameRange.start, rootNameRange.end));
    const rootLiteral = parseGlobalVariableLiteral(source, rootNameRange);
    const computedFieldOwner = findComputedFieldOwner(caller, rootName);
    const rootLocalVariable = findRoutineVariableWithComputedFieldPriority(caller, rootName);
    const globalVariable = findGlobalVariableWithComputedFieldPriority(caller, globalVariables, rootName);
    if (rootLocalVariable) {
        variableAccesses.push({
            reference: createTypeReference(source, rootNameRange),
            type: rootLocalVariable.type,
            scope: caller.range.start
        });
    }
    else if (globalVariable?.typeName) {
        variableAccesses.push({
            reference: createTypeReference(source, rootNameRange),
            type: createSyntheticTypeReference(globalVariable.typeName, rootNameRange)
        });
    }
    let rootType = rootLocalVariable?.type ??
        (globalVariable?.typeName
            ? createSyntheticTypeReference(globalVariable.typeName, globalVariable.type?.range ?? globalVariable.declaration.name.range)
            : undefined) ??
        computedFieldOwner;
    const rootLiteralTypeName = rootLiteral && rootLiteral.kind !== 'null'
        ? inferGlobalVariableTypeName(rootLiteral)
        : undefined;
    if (rootLiteralTypeName) {
        rootType = symbols.lookup(rootLiteralTypeName)
            ? createSyntheticTypeReference(rootLiteralTypeName, rootNameRange)
            : undefined;
    }
    if (!rootType && !rootLocalVariable && !globalVariable && fieldRanges.length > 0) {
        const rootTypeSymbol = symbols.lookup(rootName);
        if (rootTypeSymbol) {
            rootType = createSyntheticTypeReference(rootTypeSymbol.name, rootNameRange);
        }
        const firstFieldName = normalizeTypeName(source.slice(fieldRanges[0].start, fieldRanges[0].end));
        if (rootTypeSymbol && findComputedFieldRoutine(createSyntheticTypeReference(rootTypeSymbol.name, rootNameRange), firstFieldName, routines, symbols)) {
            rootType = createSyntheticTypeReference(rootTypeSymbol.name, rootNameRange);
        }
    }
    if (!rootType && fieldRanges.length === 1) {
        const operatorName = normalizeTypeName(source.slice(fieldRanges[0].start, fieldRanges[0].end));
        if (operatorName === 'magnitude') {
            return createSyntheticTypeReference('number', fieldRanges[0]);
        }
        if (operatorName === 'whereabouts') {
            return createSyntheticTypeReference('pointer', fieldRanges[0]);
        }
    }
    if (!rootType || fieldRanges.some(fieldRange => fieldRange.start === fieldRange.end)) {
        return undefined;
    }
    let currentType = rootType;
    const resolvedAccesses = [];
    for (let index = 0; index < fieldRanges.length; index++) {
        const fieldRange = fieldRanges[index];
        const fieldName = normalizeTypeName(source.slice(fieldRange.start, fieldRange.end));
        if (['whereabouts', 'magnitude', 'target'].includes(fieldName)) {
            const operatorType = resolveTypeOperator(fieldName, currentType, symbols);
            if (operatorType) {
                currentType = operatorType;
            }
            continue;
        }
        const operator = fieldName.match(/^(whereabouts|magnitude|target)\s+(.+)$/u);
        const exactField = findStructureField(currentType.name, fieldName, symbols);
        if (operator &&
            (!exactField?.name ||
                normalizeTypeName(exactField.name.name) !== fieldName)) {
            const memberName = normalizeTypeName(operator[2]);
            const member = findStructureField(currentType.name, memberName, symbols);
            if (!member) {
                const computedField = findComputedFieldRoutine(currentType, memberName, routines, symbols);
                if (!computedField) {
                    return undefined;
                }
                computedFieldAccesses.push({
                    reference: createTypeReference(source, fieldRange),
                    target: computedField.routine
                });
                currentType = computedField.valueType;
            }
            else {
                resolvedAccesses.push({
                    reference: createTypeReference(source, fieldRange),
                    target: member
                });
                currentType = member.kind === 'named' ? member.type : member.elementType;
            }
            const operatorType = resolveTypeOperator(operator[1], currentType, symbols);
            if (operatorType) {
                currentType = operatorType;
            }
            continue;
        }
        let lookupType = currentType;
        const globalVariableField = index === 0
            ? findGlobalVariableField(globalVariable, fieldName, symbols)
            : undefined;
        let field = globalVariableField;
        let nestedFields = index === 0 && !field
            ? findNestedGlobalVariableFields(globalVariable, fieldName, symbols)
            : [];
        let computedField;
        let listElementType;
        const visitedPointerTypes = new Set();
        while (!field && nestedFields.length === 0 && !computedField && !listElementType) {
            const normalizedTypeName = normalizeTypeName(lookupType.name);
            if (visitedPointerTypes.has(normalizedTypeName)) {
                break;
            }
            visitedPointerTypes.add(normalizedTypeName);
            listElementType = resolveListSpecialField(source, lookupType, fieldRange, symbols, caller);
            if (listElementType) {
                break;
            }
            const directField = findStructureField(lookupType.name, fieldName, symbols);
            if (directField) {
                nestedFields = findNestedStructureFields(lookupType.name, fieldName, symbols);
                field = directField;
                break;
            }
            nestedFields = findNestedStructureFields(lookupType.name, fieldName, symbols);
            if (nestedFields.length > 0) {
                break;
            }
            computedField = findComputedFieldRoutine(lookupType, fieldName, routines, symbols, index === 0 ? globalVariable : undefined);
            if (computedField) {
                break;
            }
            const pointedType = resolveTypeOperator('target', lookupType, symbols);
            if (!pointedType ||
                visitedPointerTypes.has(normalizeTypeName(pointedType.name))) {
                break;
            }
            lookupType = pointedType;
        }
        if (field?.name &&
            nestedFields.length > 0 &&
            normalizeTypeName(field.name.name) !== fieldName) {
            const fieldType = field.kind === 'named'
                ? field.type
                : field.elementType;
            const fieldDistance = expectedTypeName
                ? getRoutineArgumentTypeDistance(fieldType, expectedTypeName, symbols)
                : undefined;
            const nestedFieldDistance = expectedTypeName
                ? Math.min(...nestedFields.map(nestedField => getRoutineArgumentTypeDistance(nestedField.type, expectedTypeName, symbols) ?? Number.POSITIVE_INFINITY))
                : undefined;
            if (!expectedTypeName ||
                nestedFieldDistance === undefined ||
                !Number.isFinite(nestedFieldDistance) ||
                (fieldDistance !== undefined &&
                    fieldDistance <= nestedFieldDistance)) {
                nestedFields = [];
            }
            else {
                field = undefined;
            }
        }
        if (index === fieldRanges.length - 1 &&
            nestedFields.length > 1 &&
            expectedTypeName) {
            const compatibleFields = nestedFields.map(field => ({
                field,
                distance: getRoutineArgumentTypeDistance(field.type, expectedTypeName, symbols)
            })).filter((candidate) => candidate.distance !== undefined);
            const bestDistance = Math.min(...compatibleFields.map(candidate => candidate.distance));
            const bestFields = compatibleFields.filter(candidate => candidate.distance === bestDistance);
            if (bestFields.length === 1 &&
                normalizeTypeName(bestFields[0].field.name.name) !== fieldName) {
                field = bestFields[0].field;
                nestedFields = [];
            }
        }
        if (nestedFields.length > 1) {
            const message = `Ambiguous structure field access "${source.slice(fieldRange.start, fieldRange.end).trim()}".`;
            if (!diagnostics?.some(diagnostic => diagnostic.message === message &&
                diagnostic.range.start === fieldRange.start &&
                diagnostic.range.end === fieldRange.end)) {
                diagnostics?.push({ message, range: fieldRange, severity: 'hint' });
            }
            const commonTypeName = nestedFields[0].type.normalizedName;
            if (nestedFields.every(field => field.type.normalizedName === commonTypeName)) {
                currentType = nestedFields[0].type;
                continue;
            }
            field = nestedFields[0];
        }
        field = field ?? nestedFields[0];
        if (!field && computedField) {
            computedFieldAccesses.push({
                reference: createTypeReference(source, fieldRange),
                target: computedField.routine
            });
            currentType = computedField.valueType;
            continue;
        }
        if (!field && listElementType) {
            currentType = listElementType;
            continue;
        }
        if (!field) {
            return undefined;
        }
        resolvedAccesses.push({
            reference: createTypeReference(source, fieldRange),
            target: field,
            container: globalVariableField
                ? globalVariable?.typeName
                : undefined
        });
        currentType = field.kind === 'named' ? field.type : field.elementType;
    }
    fieldAccesses.push(...resolvedAccesses);
    return currentType;
}
function resolveListSpecialField(source, listType, range, symbols, caller) {
    const isThingList = symbols.getBaseTypeDistance(listType.name, 'thing') !== undefined;
    const isThingsList = symbols.getBaseTypeDistance(listType.name, 'things') !== undefined;
    if (!isThingList && !isThingsList) {
        return undefined;
    }
    const rawFieldName = source.slice(range.start, range.end);
    const prefixForm = /^(first|last|next|previous)(?:\s+(.+))?$/iu.exec(rawFieldName);
    if (!prefixForm) {
        return undefined;
    }
    const accessWord = prefixForm[1].toLowerCase();
    const elementName = prefixForm[2];
    const accessKind = accessWord === 'first'
        ? 'first'
        : accessWord === 'last'
            ? 'last'
            : accessWord === 'next'
                ? 'next'
                : 'previous';
    const elementNameStart = elementName
        ? rawFieldName.indexOf(elementName)
        : 0;
    const elementRange = elementName
        ? trimRange(source, range.start + elementNameStart, range.start + elementNameStart + elementName.length)
        : range;
    const listElementField = !elementName && !isThingList
        ? findStructureField(listType.name, accessWord, symbols)
        : undefined;
    const elementTypeName = elementName ??
        (isThingList
            ? symbols.lookup(listType.name)?.name
            : listElementField?.kind === 'named'
                ? listElementField.type.name
                : undefined);
    const elementSymbol = elementTypeName
        ? symbols.lookup(elementTypeName)
        : undefined;
    if (!elementSymbol) {
        return undefined;
    }
    const access = {
        kind: accessKind,
        reference: createTypeReference(source, range),
        listType: createSyntheticTypeReference(listType.name, range),
        elementType: createSyntheticTypeReference(elementSymbol.name, elementRange)
    };
    if (!caller.listSpecialFieldAccesses.some(existing => existing.kind === access.kind &&
        existing.reference.range.start === access.reference.range.start &&
        existing.reference.range.end === access.reference.range.end)) {
        caller.listSpecialFieldAccesses.push(access);
    }
    return access.elementType;
}
function resolveTypeOperator(operator, type, symbols) {
    if (operator === 'magnitude') {
        const numberType = symbols.lookup('number');
        return numberType
            ? createSyntheticTypeReference(numberType.name, type.range)
            : undefined;
    }
    if (operator === 'whereabouts') {
        const pointerType = symbols.entries
            .filter(symbol => symbol.pointedType &&
            symbols.getBaseTypeDistance(type.name, symbol.pointedType.name) !== undefined)
            .sort((first, second) => (symbols.getBaseTypeDistance(type.name, first.pointedType.name) ?? Number.MAX_SAFE_INTEGER) -
            (symbols.getBaseTypeDistance(type.name, second.pointedType.name) ?? Number.MAX_SAFE_INTEGER))[0];
        if (pointerType) {
            return createSyntheticTypeReference(pointerType.name, type.range);
        }
        const genericPointer = symbols.lookup('pointer');
        return genericPointer
            ? createSyntheticTypeReference(genericPointer.name, type.range)
            : undefined;
    }
    if (operator === 'target') {
        let pointer = symbols.lookup(type.name);
        const visited = new Set();
        while (pointer && !visited.has(pointer)) {
            if (pointer.pointedType) {
                return createSyntheticTypeReference(pointer.pointedType.name, type.range);
            }
            visited.add(pointer);
            pointer = pointer.baseType
                ? symbols.lookup(pointer.baseType.name)
                : undefined;
        }
        return undefined;
    }
    return undefined;
}
function createSyntheticTypeReference(name, range) {
    return {
        name,
        normalizedName: normalizeTypeName(name),
        range
    };
}
function resolveRoutineCandidateTypes(routine, symbols) {
    const resolveParameters = (parameters) => parameters.map(parameter => {
        const type = resolveRoutineParameterTypeReference(parameter, symbols);
        return type ? { ...parameter, type } : parameter;
    });
    const parameters = resolveParameters(routine.parameters);
    const computedField = routine.computedField
        ? {
            ...routine.computedField,
            valueType: parameters[0]?.type ?? routine.computedField.valueType
        }
        : undefined;
    return {
        ...routine,
        parameters,
        alternateParameters: routine.alternateParameters.map(resolveParameters),
        returnParameter: routine.returnParameter
            ? resolveParameters([routine.returnParameter])[0]
            : undefined,
        computedField
    };
}
function createWorkspaceRoutineCandidates(routines, symbols, globalVariables) {
    const candidates = routines.map(routine => resolveRoutineCandidateTypes(routine, symbols));
    resolveComputedFields(candidates, symbols, new GlobalVariableSymbolTable(globalVariables), []);
    return candidates;
}
function findComputedFieldRoutine(structureType, fieldName, routines, symbols, globalVariable) {
    const candidates = getComputedFieldRoutineIndex(routines).get(fieldName) ?? [];
    let bestMatch;
    for (const routine of candidates) {
        const computedField = routine.computedField;
        if (!computedField) {
            continue;
        }
        if (computedField.globalVariable &&
            normalizeTypeName(computedField.globalVariable.name) !==
                normalizeTypeName(globalVariable?.name ?? '')) {
            continue;
        }
        const ownerDistance = computedField.globalVariable ? 0 : 1;
        const directTypeDistance = getRoutineArgumentTypeDistance(structureType, computedField.structureType.name, symbols);
        const nestedTypeDistance = directTypeDistance === undefined
            ? getNestedComputedFieldOwnerTypeDistance(structureType, computedField.structureType.name, symbols, globalVariable?.declaration.fields)
            : undefined;
        const typeDistance = directTypeDistance ?? nestedTypeDistance;
        if (typeDistance === undefined) {
            continue;
        }
        const ownerNestingDistance = directTypeDistance === undefined ? 1 : 0;
        const valueType = computedField.valueType ??
            resolveRoutineParameterTypeReference(routine.parameters[0], symbols);
        if (!valueType ||
            bestMatch && (ownerDistance > bestMatch.ownerDistance ||
                ownerDistance === bestMatch.ownerDistance &&
                    ownerNestingDistance > bestMatch.ownerNestingDistance ||
                ownerDistance === bestMatch.ownerDistance &&
                    ownerNestingDistance === bestMatch.ownerNestingDistance &&
                    typeDistance >= bestMatch.typeDistance)) {
            continue;
        }
        bestMatch = {
            routine,
            valueType,
            ownerDistance,
            ownerNestingDistance,
            typeDistance
        };
    }
    return bestMatch
        ? { routine: bestMatch.routine, valueType: bestMatch.valueType }
        : undefined;
}
function getNestedComputedFieldOwnerTypeDistance(structureType, expectedTypeName, symbols, additionalFields = []) {
    let structure = symbols.lookup(structureType.name);
    const visited = new Set();
    let bestDistance;
    for (const field of additionalFields) {
        if (field.kind !== 'named') {
            continue;
        }
        const distance = getRoutineArgumentTypeDistance(field.type, expectedTypeName, symbols);
        if (distance !== undefined && (bestDistance === undefined || distance < bestDistance)) {
            bestDistance = distance;
        }
    }
    while (structure && !visited.has(structure)) {
        visited.add(structure);
        for (const field of structure.fields ?? []) {
            if (field.kind !== 'named') {
                continue;
            }
            const distance = getRoutineArgumentTypeDistance(field.type, expectedTypeName, symbols);
            if (distance !== undefined && (bestDistance === undefined || distance < bestDistance)) {
                bestDistance = distance;
            }
        }
        structure = structure.baseType
            ? symbols.lookup(structure.baseType.name)
            : undefined;
    }
    return bestDistance;
}
function resolveRoutineParameterTypeReference(parameter, symbols) {
    if (!parameter) {
        return undefined;
    }
    const words = [...parameter.type.name.matchAll(/\S+/gu)];
    for (let firstWord = 0; firstWord < words.length; firstWord++) {
        const candidateName = words.slice(firstWord).map(word => word[0]).join(' ');
        if (!symbols.lookup(candidateName)) {
            continue;
        }
        return candidateName === parameter.type.name
            ? parameter.type
            : createSyntheticTypeReference(candidateName, parameter.type.range);
    }
    return undefined;
}
const computedFieldRoutineIndexes = new WeakMap();
function getComputedFieldRoutineIndex(routines) {
    const cachedIndex = computedFieldRoutineIndexes.get(routines);
    if (cachedIndex) {
        return cachedIndex;
    }
    const index = new Map();
    for (const routine of routines) {
        if (!routine.computedField) {
            continue;
        }
        const candidates = index.get(routine.computedField.name.normalizedName) ?? [];
        candidates.push(routine);
        index.set(routine.computedField.name.normalizedName, candidates);
    }
    computedFieldRoutineIndexes.set(routines, index);
    return index;
}
function findStructureAccessMarkers(source, range) {
    if (!activeRoutineResolutionProfileCounters) {
        return findStructureAccessMarkersCore(source, range);
    }
    return profileRoutineResolutionHelper('findStructureAccessMarkers', range, () => findStructureAccessMarkersCore(source, range));
}
function findStructureAccessMarkersCore(source, range) {
    const markers = [];
    let quotedRanges;
    let quotedRangeIndex = 0;
    const possessives = /['’]s\b|(?<=s)['’](?=\s)/giu;
    possessives.lastIndex = range.start;
    let possessiveMatch;
    while ((possessiveMatch = possessives.exec(source)) &&
        possessiveMatch.index < range.end) {
        quotedRanges ??= findQuotedRanges(source, range);
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= possessiveMatch.index) {
            quotedRangeIndex++;
        }
        if (possessives.lastIndex <= range.end &&
            !(quotedRanges[quotedRangeIndex] &&
                quotedRanges[quotedRangeIndex].start <= possessiveMatch.index &&
                quotedRanges[quotedRangeIndex].end > possessiveMatch.index)) {
            markers.push({
                start: possessiveMatch.index,
                end: possessiveMatch.index + possessiveMatch[0].length
            });
        }
    }
    return markers;
}
function isLiteralStructureAccess(source, range) {
    const marker = findStructureAccessMarkers(source, range)[0];
    if (!marker) {
        return false;
    }
    const root = trimRange(source, range.start, marker.start);
    const literal = parseGlobalVariableLiteral(source, root);
    return literal !== undefined && literal.kind !== 'null';
}
function isPossessiveStructureAccessMarker(marker) {
    return /^['’]s$/iu.test(marker) || /^['’]$/u.test(marker);
}
function findStructureField(typeName, fieldName, symbols) {
    let symbol = symbols.lookup(typeName);
    const visited = new Set();
    const inheritedSymbols = [];
    while (symbol && !visited.has(symbol)) {
        visited.add(symbol);
        inheritedSymbols.push(symbol);
        symbol = symbol.baseType ? symbols.lookup(symbol.baseType.name) : undefined;
    }
    const visibleFields = inheritedSymbols.flatMap(current => current.fields ?? []);
    const exactField = visibleFields.find(candidate => candidate.name &&
        normalizeTypeName(candidate.name.name) === fieldName);
    if (exactField) {
        return exactField;
    }
    return visibleFields.find(candidate => candidate.name &&
        isNameAbbreviation(candidate.name.name, fieldName));
}
function isNameAbbreviation(declaredName, referenceName) {
    const normalizedReference = normalizeTypeName(referenceName);
    let candidate = normalizeTypeName(declaredName);
    while (candidate) {
        if (candidate === normalizedReference) {
            return true;
        }
        const lastWordStart = candidate.lastIndexOf(' ');
        if (lastWordStart === -1) {
            break;
        }
        candidate = candidate.slice(0, lastWordStart).trimEnd();
    }
    return false;
}
function findGlobalVariableField(variable, fieldName, symbols) {
    const fields = variable?.declaration.fields ?? [];
    const exactField = fields.find(field => field.name &&
        normalizeTypeName(field.name.name) === fieldName);
    return exactField ?? fields.find(field => field.name &&
        (isNameAbbreviation(field.name.name, fieldName) ||
            field.kind === 'named' && isSingularListFieldAlias(field, fieldName, symbols)));
}
function findGlobalVariable(globalVariables, name) {
    const exactMatch = globalVariables.lookup(name);
    if (exactMatch) {
        return exactMatch;
    }
    if (!enableGlobalVariableAbbreviations) {
        return undefined;
    }
    return globalVariables.entries.find(variable => isNameAbbreviation(variable.name, name));
}
function findNestedGlobalVariableFields(variable, fieldName, symbols) {
    const nestedFields = [];
    for (const field of variable?.declaration.fields ?? []) {
        if (field.kind === 'named') {
            nestedFields.push(...findNestedStructureFields(field.type.name, fieldName, symbols));
        }
    }
    return nestedFields;
}
function findNestedStructureFields(typeName, fieldName, symbols, ancestors = new Set()) {
    const normalizedTypeName = normalizeTypeName(typeName);
    const normalizedFieldName = normalizeTypeName(fieldName);
    const ancestorKey = [...ancestors]
        .map(normalizeTypeName)
        .sort()
        .join(',');
    const cacheKey = `${normalizedTypeName}:${normalizedFieldName}:${ancestorKey}`;
    let symbolCache = nestedStructureFieldsCache.get(symbols);
    if (!symbolCache) {
        symbolCache = new Map();
        nestedStructureFieldsCache.set(symbols, symbolCache);
    }
    const cachedFields = symbolCache.get(cacheKey);
    if (cachedFields) {
        return cachedFields;
    }
    if (!activeRoutineResolutionProfileCounters) {
        const fields = findNestedStructureFieldsCore(typeName, fieldName, symbols, ancestors);
        symbolCache.set(cacheKey, fields);
        return fields;
    }
    const fields = profileRoutineResolutionHelper('findNestedStructureFields', undefined, () => findNestedStructureFieldsCore(typeName, fieldName, symbols, ancestors));
    symbolCache.set(cacheKey, fields);
    return fields;
}
function findNestedStructureFieldsCore(typeName, fieldName, symbols, ancestors = new Set()) {
    const symbol = symbols.lookup(typeName);
    if (!symbol || ancestors.has(symbol.normalizedName)) {
        return [];
    }
    const nestedAncestors = new Set(ancestors);
    nestedAncestors.add(symbol.normalizedName);
    const visibleFields = [];
    const visibleNames = new Set();
    const visited = new Set();
    let currentSymbol = symbol;
    while (currentSymbol && !visited.has(currentSymbol)) {
        visited.add(currentSymbol);
        for (const field of currentSymbol.fields ?? []) {
            if (field.kind !== 'named') {
                continue;
            }
            const normalizedName = normalizeTypeName(field.name.name);
            if (!visibleNames.has(normalizedName)) {
                visibleNames.add(normalizedName);
                visibleFields.push(field);
            }
        }
        currentSymbol = currentSymbol.baseType
            ? symbols.lookup(currentSymbol.baseType.name)
            : undefined;
    }
    const exactMatches = visibleFields.filter(field => normalizeTypeName(field.name.name) === normalizeTypeName(fieldName) ||
        isSingularListFieldAlias(field, fieldName, symbols));
    const matches = [...exactMatches];
    for (const field of visibleFields) {
        if (exactMatches.length === 0 &&
            isNameAbbreviation(field.name.name, fieldName)) {
            matches.push(field);
        }
        if (symbols.getBaseTypeDistance(field.type.name, 'record') !== undefined ||
            symbols.getBaseTypeDistance(field.type.name, 'thing') !== undefined) {
            matches.push(...findNestedStructureFields(field.type.name, fieldName, symbols, nestedAncestors));
        }
    }
    return matches;
}
function isSingularListFieldAlias(field, fieldName, symbols) {
    const fieldType = symbols.lookup(field.type.name);
    return Boolean(fieldType &&
        symbols.getBaseTypeDistance(fieldType.name, 'thing') !== undefined &&
        normalizeTypeName(fieldType.name) === fieldName &&
        normalizeTypeName(field.name.name) === normalizeTypeName(fieldType.pluralName));
}
function resolveVariableType(routine, globalVariables, name) {
    const localVariable = findRoutineVariable(routine, name);
    if (localVariable) {
        return localVariable.type;
    }
    const globalVariable = findGlobalVariable(globalVariables, name);
    const typeName = globalVariable?.typeName;
    return typeName
        ? {
            name: typeName,
            normalizedName: normalizeTypeName(typeName),
            range: globalVariable.type?.range ?? globalVariable.declaration.name.range
        }
        : undefined;
}
function findComputedFieldOwner(routine, name) {
    const owner = routine.computedField?.structureType;
    return owner?.normalizedName === normalizeTypeName(name)
        ? owner
        : undefined;
}
function findRoutineVariableWithComputedFieldPriority(routine, name) {
    const exactVariable = findRoutineVariableExact(routine, name);
    if (exactVariable || findComputedFieldOwner(routine, name)) {
        return exactVariable;
    }
    return findRoutineVariable(routine, name);
}
function findGlobalVariableWithComputedFieldPriority(routine, globalVariables, name) {
    const exactVariable = globalVariables.lookup(name);
    if (exactVariable || findComputedFieldOwner(routine, name)) {
        return exactVariable;
    }
    return findGlobalVariable(globalVariables, name);
}
function findRoutineVariable(routine, name) {
    const exactVariable = findRoutineVariableExact(routine, name);
    if (exactVariable) {
        return exactVariable;
    }
    const variables = [
        ...[...routine.localVariables].reverse(),
        ...routine.parameters,
        ...(routine.returnParameter ? [routine.returnParameter] : [])
    ];
    const abbreviatedVariable = variables.find(variable => isNameAbbreviation(variable.name.name, name));
    if (abbreviatedVariable) {
        return abbreviatedVariable;
    }
    return routine.preservedParameters.find(preserved => isNameAbbreviation(preserved.originalName, name))?.parameter;
}
function findRoutineVariableExact(routine, name) {
    const localVariable = [...routine.localVariables]
        .reverse()
        .find(variable => variable.name.normalizedName === name);
    if (localVariable) {
        return localVariable;
    }
    const parameter = routine.parameters.find(parameter => parameter.name.normalizedName === name);
    if (parameter) {
        return parameter;
    }
    if (routine.returnParameter?.name.normalizedName === name) {
        return routine.returnParameter;
    }
    return routine.preservedParameters.find(preserved => normalizeTypeName(preserved.originalName) === name)?.parameter;
}
function isCompatibleType(actual, expected, symbols) {
    return nullLiteralWords.has(actual.normalizedName) ||
        getRoutineArgumentTypeDistance(actual, expected.name, symbols) !== undefined ||
        actual.normalizedName === expected.normalizedName;
}
function getRoutineArgumentTypeDistance(actual, expectedName, symbols) {
    if (nullLiteralWords.has(actual.normalizedName)) {
        return 0;
    }
    const exactDistance = symbols.getBaseTypeDistance(actual.name, expectedName);
    if (exactDistance !== undefined) {
        return exactDistance;
    }
    const expectedSymbol = symbols.lookup(expectedName);
    if (expectedSymbol?.normalizedName === 'pointer') {
        const pointerDistance = getPointerTypeDistance(actual.name, symbols);
        if (pointerDistance !== undefined) {
            return pointerDistance + 1;
        }
    }
    return symbols.getPluralMatches(expectedName)
        .map(symbol => symbols.getBaseTypeDistance(actual.name, symbol.name))
        .find((distance) => distance !== undefined);
}
function getGenericListArgumentTypeContext(source, argument, expectedTypeName, symbols) {
    const expectedType = symbols.lookup(expectedTypeName)?.normalizedName;
    return expectedType &&
        ['elemento', 'listagem'].includes(expectedType) &&
        findStructureAccessMarkers(source, argument).length > 0
        ? expectedTypeName
        : undefined;
}
function getPointerTypeDistance(typeName, symbols) {
    let symbol = symbols.lookup(typeName);
    const visited = new Set();
    let distance = 0;
    while (symbol && !visited.has(symbol)) {
        if (symbol.pointedType) {
            return distance;
        }
        visited.add(symbol);
        symbol = symbol.baseType
            ? symbols.lookup(symbol.baseType.name)
            : undefined;
        distance++;
    }
    return undefined;
}
function getLiteralRoutineArgumentTypeDistance(source, argument, expectedName, symbols) {
    const literal = parseGlobalVariableLiteral(source, argument);
    if (!literal || literal.kind === 'null') {
        return undefined;
    }
    const candidateTypes = literal.kind === 'integer'
        ? [
            ...(Number(literal.text) >= 0 && Number(literal.text) <= 255 ? ['byte'] : []),
            'number'
        ]
        : literal.kind === 'fraction' || literal.kind === 'mixed'
            ? ['fraction']
            : literal.kind === 'hexadecimal'
                ? ['hex string']
                : ['string'];
    const distances = candidateTypes
        .map(typeName => symbols.getBaseTypeDistance(expectedName, typeName))
        .filter((distance) => distance !== undefined);
    return distances.length
        ? -Math.min(...distances)
        : undefined;
}
function resolveRoutineExpressionType(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, parsedExpression, argumentTypeResolutionCache, implicitDefiniteArticle = false) {
    if (activeRoutineResolutionProfileCounters) {
        activeRoutineResolutionProfileCounters.expressionTypeResolutions++;
        if (activeRoutineResolutionProfileCounters.currentCall) {
            activeRoutineResolutionProfileCounters.currentCall
                .expressionTypeResolutions++;
        }
    }
    if (!activeRoutineResolutionProfileCounters) {
        return resolveRoutineExpressionTypeCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, parsedExpression, argumentTypeResolutionCache, implicitDefiniteArticle);
    }
    return profileRoutineResolutionHelper('resolveRoutineExpressionType', argument, () => resolveRoutineExpressionTypeCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, parsedExpression, argumentTypeResolutionCache, implicitDefiniteArticle));
}
function resolveRoutineExpressionTypeCore(source, argument, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, diagnostics, parsedExpression, argumentTypeResolutionCache, implicitDefiniteArticle = false) {
    const expression = parsedExpression === null
        ? undefined
        : parsedExpression ?? parseRoutineExpression(source, argument, []);
    if (!expression || expression.kind === 'operand') {
        return undefined;
    }
    const resolveType = (node, inheritedImplicitDefiniteArticle = false) => {
        if (node.kind === 'unary') {
            return resolveType(node.operand, inheritedImplicitDefiniteArticle);
        }
        if (node.kind === 'operand') {
            const implicitDefiniteArticle = node.implicitDefiniteArticle ??
                inheritedImplicitDefiniteArticle;
            const cacheKey = `${node.range.start}:${node.range.end}:${implicitDefiniteArticle ? 1 : 0}`;
            const cacheHit = Boolean(argumentTypeResolutionCache?.has(cacheKey));
            if (cacheHit) {
                if (activeRoutineResolutionProfileCounters) {
                    activeRoutineResolutionProfileCounters.expressionOperandCacheHits++;
                    if (activeRoutineResolutionProfileCounters.currentCall) {
                        activeRoutineResolutionProfileCounters.currentCall
                            .expressionOperandCacheHits++;
                    }
                }
            }
            if (argumentTypeResolutionCache &&
                !cacheHit &&
                activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters.expressionOperandCacheMisses++;
                if (activeRoutineResolutionProfileCounters.currentCall) {
                    activeRoutineResolutionProfileCounters.currentCall
                        .expressionOperandCacheMisses++;
                }
            }
            const type = resolveRoutineArgumentTypeWithCache(source, node.range, caller, globalVariables, symbols, fieldAccesses, routines, computedFieldAccesses, variableAccesses, implicitDefiniteArticle, diagnostics, argumentTypeResolutionCache);
            if (!cacheHit && activeRoutineResolutionProfileCounters) {
                activeRoutineResolutionProfileCounters.expressionOperandResolutions++;
                if (activeRoutineResolutionProfileCounters.currentCall) {
                    activeRoutineResolutionProfileCounters.currentCall
                        .expressionOperandResolutions++;
                }
            }
            return type;
        }
        if (![
            'plus',
            'minus',
            'times',
            'divided by',
            'then',
            '/'
        ].includes(node.operator)) {
            return undefined;
        }
        const leftType = resolveType(node.left, inheritedImplicitDefiniteArticle);
        const rightType = resolveType(node.right);
        if (!leftType || !rightType) {
            return undefined;
        }
        if (node.operator === 'then') {
            return isStringConvertibleType(leftType, routines, symbols) &&
                isStringConvertibleType(rightType, routines, symbols)
                ? createSyntheticTypeReference('string', node.range)
                : undefined;
        }
        const numericTypes = ['fraction', 'ratio', 'number', 'byte'];
        const getNumericBase = (type) => numericTypes.find(typeName => symbols.getBaseTypeDistance(type.name, typeName) !== undefined);
        const leftBase = getNumericBase(leftType);
        const rightBase = getNumericBase(rightType);
        if (node.operator === '/') {
            return leftBase && rightBase
                ? createSyntheticTypeReference('fraction', node.range)
                : undefined;
        }
        if (['plus', 'minus', 'times', 'divided by'].includes(node.operator)) {
            const leftIsPointer = getPointerTypeDistance(leftType.name, symbols) !== undefined;
            const rightIsPointer = getPointerTypeDistance(rightType.name, symbols) !== undefined;
            if (leftIsPointer &&
                (rightIsPointer || rightBase)) {
                return leftType;
            }
            if (rightIsPointer &&
                leftBase) {
                return rightType;
            }
            if (['plus', 'minus'].includes(node.operator) &&
                symbols.lookup(leftType.name)?.isScalar &&
                rightBase) {
                return leftType;
            }
            if (node.operator === 'times') {
                const leftSymbol = symbols.lookup(leftType.name);
                const rightSymbol = symbols.lookup(rightType.name);
                if (leftSymbol?.isScalar &&
                    rightBase === 'number' &&
                    !rightSymbol?.isScalar) {
                    return leftType;
                }
                if (rightSymbol?.isScalar &&
                    leftBase === 'number' &&
                    !leftSymbol?.isScalar) {
                    return rightType;
                }
                if (leftSymbol?.isScalar && rightBase === 'fraction') {
                    return leftType;
                }
                if (rightSymbol?.isScalar && leftBase === 'fraction') {
                    return rightType;
                }
                if (leftSymbol?.isScalar &&
                    rightSymbol?.isScalar &&
                    leftSymbol.scale === rightSymbol.scale) {
                    return leftType;
                }
            }
            const commonNumericPair = symbols.entries
                .map(symbol => ({
                symbol,
                leftDistance: symbols.getBaseTypeDistance(leftType.name, symbol.name),
                rightDistance: symbols.getBaseTypeDistance(rightType.name, symbol.name)
            }))
                .filter(candidate => candidate.leftDistance !== undefined &&
                candidate.rightDistance !== undefined &&
                candidate.symbol.fields?.length === 2 &&
                candidate.symbol.fields.every(field => field.kind === 'named' && getNumericBase(field.type) !== undefined))
                .sort((first, second) => (first.leftDistance ?? Number.MAX_SAFE_INTEGER) +
                (first.rightDistance ?? Number.MAX_SAFE_INTEGER) -
                (second.leftDistance ?? Number.MAX_SAFE_INTEGER) -
                (second.rightDistance ?? Number.MAX_SAFE_INTEGER))[0];
            if (commonNumericPair) {
                return createSyntheticTypeReference(commonNumericPair.symbol.name, node.range);
            }
        }
        if (node.operator === 'divided by' &&
            leftBase !== 'fraction' &&
            rightBase !== 'fraction' &&
            symbols.lookup(leftType.name)?.isScalar &&
            !symbols.lookup(rightType.name)?.isScalar) {
            return leftType;
        }
        if (!leftBase || !rightBase) {
            return undefined;
        }
        const resultBase = node.operator === 'divided by' ||
            leftBase === 'fraction' || rightBase === 'fraction'
            ? 'fraction'
            : leftBase === 'number' || rightBase === 'number'
                ? 'number'
                : 'byte';
        return createSyntheticTypeReference(resultBase, node.range);
    };
    return resolveType(expression, implicitDefiniteArticle);
}
function isStringConvertibleType(actualType, routines, symbols) {
    if (getRoutineArgumentTypeDistance(actualType, 'string', symbols) !== undefined) {
        return true;
    }
    return routines.some(routine => {
        const signatures = [
            { name: routine.name.name, parameters: routine.parameters },
            ...routine.alternateNames.map((name, index) => ({
                name: name.name,
                parameters: routine.alternateParameters[index] ?? routine.parameters
            }))
        ];
        return signatures.some(signature => ['put', 'convert'].includes(normalizeRoutineName(signature.name)) &&
            signature.parameters.length === 2 &&
            symbols.getBaseTypeDistance(signature.parameters[1].type.name, 'string') !== undefined &&
            getRoutineArgumentTypeDistance(actualType, signature.parameters[0].type.name, symbols) !== undefined);
    });
}
function getRoutineExpressionTypeDistance(expressionType, expectedName, symbols) {
    const directDistance = getRoutineArgumentTypeDistance(expressionType, expectedName, symbols);
    if (directDistance !== undefined) {
        return directDistance;
    }
    if (symbols.lookup(expectedName)?.isScalar) {
        return undefined;
    }
    const expectedDistance = symbols.getBaseTypeDistance(expectedName, expressionType.name);
    if (expectedDistance !== undefined) {
        return -expectedDistance;
    }
    const pluralDistances = symbols.getPluralMatches(expectedName)
        .map(symbol => symbols.getBaseTypeDistance(symbol.name, expressionType.name))
        .filter((distance) => distance !== undefined);
    return pluralDistances.length
        ? -Math.min(...pluralDistances)
        : undefined;
}
const routineLocalVariableParseCaches = new WeakMap();
const routineLocalVariableParseCacheLimit = 256;
function parseLocalVariableDeclaration(source, argumentsRange, symbols, allowDeContractedArticle = false) {
    let cache = routineLocalVariableParseCaches.get(symbols);
    if (!cache) {
        cache = { source, declarations: new Map() };
        routineLocalVariableParseCaches.set(symbols, cache);
    }
    else if (cache.source !== source) {
        cache.source = source;
        cache.declarations.clear();
    }
    const cacheKey = `${argumentsRange.start}:${argumentsRange.end}:${allowDeContractedArticle}`;
    if (cache.declarations.has(cacheKey)) {
        return cache.declarations.get(cacheKey) ?? undefined;
    }
    const declaration = parseLocalVariableDeclarationUncached(source, argumentsRange, symbols, allowDeContractedArticle);
    if (cache.declarations.size >= routineLocalVariableParseCacheLimit) {
        const oldest = cache.declarations.keys().next().value;
        if (oldest !== undefined) {
            cache.declarations.delete(oldest);
        }
    }
    cache.declarations.set(cacheKey, declaration ?? null);
    return declaration;
}
function parseLocalVariableDeclarationUncached(source, argumentsRange, symbols, allowDeContractedArticle) {
    const castMatch = /\b(as|like)\s+\b/iu.exec(source.slice(argumentsRange.start, argumentsRange.end));
    const declarationEnd = castMatch
        ? argumentsRange.start + castMatch.index
        : argumentsRange.end;
    const articles = /\p{L}+/gu;
    const quotedRanges = findQuotedRanges(source, argumentsRange);
    let quotedRangeIndex = 0;
    articles.lastIndex = argumentsRange.start;
    let articleMatch;
    let localVariable;
    while ((articleMatch = articles.exec(source)) && articleMatch.index < declarationEnd) {
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= articleMatch.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            articleMatch.index >= quotedRange.start &&
            articleMatch.index < quotedRange.end) {
            articles.lastIndex = quotedRange.end;
            continue;
        }
        const article = articleMatch[0].toLowerCase();
        if (!(allowDeContractedArticle
            ? isIndefiniteArticleOrDeContraction(article)
            : indefiniteArticles.has(article))) {
            continue;
        }
        const articleEnd = articleMatch.index + articleMatch[0].length;
        const outputMarker = findWordOutsideStrings(source, articleEnd, declarationEnd, 'sobre' // TODO: check if this should be translated as "at", "on", "over", or "about" depending on context
        );
        if (outputMarker) {
            const inputArticle = readWord(source, outputMarker.end, declarationEnd);
            const outputTypeRange = trimRange(source, articleEnd, outputMarker.start);
            const outputType = findTypeSuffix(source, outputTypeRange, symbols);
            if (inputArticle &&
                definiteArticles.has(inputArticle.value.toLowerCase()) &&
                outputType) {
                localVariable = {
                    name: createTypeReference(source, outputTypeRange),
                    type: outputType,
                    range: { start: articleMatch.index, end: declarationEnd },
                    inputArgumentRange: trimRange(source, inputArticle.start, declarationEnd)
                };
                articles.lastIndex = declarationEnd;
                continue;
            }
        }
        const marker = findAnyWord(source, articleEnd, declarationEnd, localVariableNameMarkers);
        const typeRange = trimRange(source, articleEnd, marker?.start ?? declarationEnd);
        if (typeRange.start === typeRange.end) {
            continue;
        }
        const typeWords = [];
        const typeWordPattern = /\S+/gu;
        typeWordPattern.lastIndex = typeRange.start;
        let typeWordMatch;
        while ((typeWordMatch = typeWordPattern.exec(source)) &&
            typeWordMatch.index < typeRange.end) {
            typeWords.push(typeWordMatch);
        }
        let resolvedType;
        for (const { index } of typeWords) {
            const type = symbols.lookup(source.slice(index, typeRange.end));
            if (!type) {
                continue;
            }
            resolvedType = createSyntheticTypeReference(type.name, {
                start: index,
                end: typeRange.end
            });
            break;
        }
        if (!resolvedType) {
            continue;
        }
        const nameRange = marker
            ? trimRange(source, marker.end, argumentsRange.end)
            : typeRange;
        if (nameRange.start === nameRange.end) {
            continue;
        }
        const name = marker
            ? createTypeReference(source, nameRange)
            : createExpandedAnotherReference(source, { value: articleMatch[0], start: articleMatch.index }, nameRange);
        localVariable = {
            name,
            type: resolvedType,
            range: { start: articleMatch.index, end: declarationEnd },
            implicit: !marker
        };
        articles.lastIndex = declarationEnd;
    }
    return localVariable;
}
function parseRoutineStatementLocalVariables(source, statement, symbols, routines) {
    let declarationRange = statement;
    const qualifier = findTrailingParentheticalQualifier(source, statement.start, statement.end);
    if (qualifier) {
        declarationRange = {
            ...declarationRange,
            end: qualifier.start
        };
    }
    const statementKeyword = readWord(source, statement.start, statement.end);
    if (statementKeyword?.value.toLowerCase() === 'put') {
        const destinationMarker = ['to', 'into', 'in', 'on', 'at', 'onto', 'upon']
            .map(marker => findWordOutsideStrings(source, statementKeyword.end, statement.end, marker))
            .filter((marker) => marker !== undefined)
            .sort((first, second) => first.start - second.start)[0];
        if (destinationMarker) {
            declarationRange = {
                start: statement.start,
                end: destinationMarker.start
            };
        }
    }
    const routineStartWords = getRoutineNameIndex(routines).firstWords;
    const chainedCallPattern = /\be\s+(\p{L}+)/giu;
    const declarationText = source.slice(declarationRange.start, declarationRange.end);
    let chainedCall;
    while ((chainedCall = chainedCallPattern.exec(declarationText))) {
        if (!routineStartWords.has(chainedCall[1].toLowerCase())) {
            continue;
        }
        const chainedCallStart = declarationRange.start + chainedCall.index;
        const hasNamedLocalBeforeCall = [...source.slice(declarationRange.start, chainedCallStart).matchAll(/\p{L}+/gu)].some(word => localVariableNameMarkers.has(word[0].toLowerCase()));
        if (hasNamedLocalBeforeCall) {
            declarationRange = {
                ...declarationRange,
                end: chainedCallStart
            };
            break;
        }
    }
    const quotedRanges = findQuotedRanges(source, declarationRange);
    const articles = [];
    const words = /\p{L}+/gu;
    words.lastIndex = declarationRange.start;
    let match;
    while ((match = words.exec(source)) && match.index < declarationRange.end) {
        if (!isIndefiniteArticleOrDeContraction(match[0])) {
            continue;
        }
        const range = { start: match.index, end: match.index + match[0].length };
        if (quotedRanges.some(quoted => range.start >= quoted.start && range.end <= quoted.end)) {
            continue;
        }
        articles.push(range);
    }
    const variables = [];
    for (let index = 0; index < articles.length; index++) {
        const article = articles[index];
        const argumentEnd = articles[index + 1]?.start ?? declarationRange.end;
        const firstIdentifierWord = readWord(source, article.end, argumentEnd);
        const argumentMarker = findAnyWord(source, firstIdentifierWord?.end ?? article.end, argumentEnd, routineNameDelimiters);
        const candidate = parseLocalVariableDeclaration(source, trimRange(source, article.start, argumentMarker?.start ?? argumentEnd), symbols, true);
        if (candidate) {
            variables.push(candidate);
        }
    }
    return variables;
}
function trimTrailingWord(source, range, word) {
    const words = [...source.slice(range.start, range.end).matchAll(/\p{L}+/gu)];
    const lastWord = words[words.length - 1];
    if (!lastWord || lastWord[0].toLowerCase() !== word) {
        return range;
    }
    return trimRange(source, range.start, range.start + lastWord.index);
}
function findRoutineDeclarationAtOffset(parsedDocument, offset) {
    for (const routine of parsedDocument.routines) {
        for (const call of routine.calls) {
            if (call.target &&
                offset >= call.name.range.start &&
                offset <= call.name.range.end ||
                call.target &&
                    call.qualifierRange !== undefined &&
                    offset >= call.qualifierRange.start &&
                    offset <= call.qualifierRange.end) {
                return call.target;
            }
        }
    }
    return undefined;
}
function findRoutineFieldAtOffset(parsedDocument, offset) {
    for (const routine of parsedDocument.routines) {
        for (const assignment of routine.assignments) {
            const access = assignment.fieldAccesses?.find(candidate => offset >= candidate.reference.range.start &&
                offset <= candidate.reference.range.end);
            if (access) {
                return access.target;
            }
        }
        for (const process of routine.processes) {
            const access = process.fieldAccesses.find(candidate => offset >= candidate.reference.range.start &&
                offset <= candidate.reference.range.end);
            if (access) {
                return access.target;
            }
        }
        for (const call of routine.calls) {
            const access = call.fieldAccesses?.find(candidate => offset >= candidate.reference.range.start &&
                offset <= candidate.reference.range.end);
            if (access) {
                return access.target;
            }
        }
        for (const deallocation of routine.memoryDeallocations) {
            const access = deallocation.fieldAccesses?.find(candidate => offset >= candidate.reference.range.start &&
                offset <= candidate.reference.range.end);
            if (access) {
                return access.target;
            }
        }
    }
    return undefined;
}
function findTypeDefinitionReferenceAtOffset(parsedDocument, offset) {
    for (const declaration of parsedDocument.globalVariables) {
        if (offset >= declaration.name.range.start &&
            offset <= declaration.name.range.end) {
            const typeName = declaration.type?.name ?? declaration.inferredTypeName;
            return typeName
                ? createSyntheticTypeReference(typeName, declaration.name.range)
                : undefined;
        }
    }
    const field = findRoutineFieldAtOffset(parsedDocument, offset);
    if (field) {
        return field.kind === 'named' ? field.type : field.elementType;
    }
    for (const routine of parsedDocument.routines) {
        const allocationAccess = routine.memoryAllocations
            .map(allocation => allocation.variableAccess)
            .find(access => access &&
            offset >= access.reference.range.start &&
            offset <= access.reference.range.end);
        const deallocationAccess = routine.memoryDeallocations
            .map(deallocation => deallocation.variableAccess)
            .find(access => access &&
            offset >= access.reference.range.start &&
            offset <= access.reference.range.end);
        const memoryAccess = allocationAccess ?? deallocationAccess;
        if (memoryAccess) {
            return memoryAccess.type;
        }
        const localVariable = routine.localVariables.find(variable => offset >= variable.name.range.start &&
            offset <= variable.name.range.end);
        if (localVariable) {
            return localVariable.type;
        }
        const accesses = [
            ...routine.assignments.flatMap(assignment => assignment.variableAccesses ?? []),
            ...routine.returnStatements.flatMap(returnStatement => returnStatement.variableAccesses ?? []),
            ...routine.calls.flatMap(call => call.variableAccesses ?? []),
            ...routine.processes.flatMap(process => process.variableAccesses ?? [])
        ];
        const access = accesses.find(candidate => offset >= candidate.reference.range.start &&
            offset <= candidate.reference.range.end);
        if (access) {
            return access.type;
        }
    }
    return findTypeReferenceAtOffset(parsedDocument, offset);
}
function findTypeDeclarationBaseAtOffset(parsedDocument, offset) {
    return parsedDocument.declarations.find(declaration => offset >= declaration.name.range.start &&
        offset < declaration.name.range.end)?.baseType;
}
function validateReservedNames(source, declarations, globalVariables, diagnostics) {
    for (const identifier of [
        ...declarations.map(declaration => declaration.name),
        ...globalVariables.map(declaration => declaration.name)
    ]) {
        const words = /[\p{L}\p{N}_]+/gu;
        const text = source.slice(identifier.range.start, identifier.range.end);
        let match;
        let firstWord = true;
        while ((match = words.exec(text))) {
            if (firstWord) {
                firstWord = false;
                continue;
            }
            const reservedWord = match[0].toLowerCase();
            if (!reservedIdentifierWords.has(reservedWord)) {
                continue;
            }
            const previousCharacter = match.index > 0 ? text[match.index - 1] : '';
            const nextCharacter = text[match.index + match[0].length] ?? '';
            if (isIdentifierJoiner(previousCharacter) || isIdentifierJoiner(nextCharacter)) {
                continue;
            }
            if (match[0] === 'EM' ||
                reservedWord === 'and' && isLetterName(text, match.index, match[0].length)) {
                continue;
            }
            const start = identifier.range.start + match.index;
            diagnostics.push({
                message: `Reserved word "${match[0]}" cannot be used in an identifier.`,
                range: { start, end: start + match[0].length }
            });
        }
    }
}
function isIdentifierJoiner(character) {
    return character === '-' || character === '/' || character === "'";
}
function isLetterName(text, start, length) {
    const prefix = text.slice(0, start);
    const suffix = text.slice(start + length);
    return /^(?:(?:the|letter)\s*)?$/iu.test(prefix) &&
        /^\s+(?:uppercase|lowercase)(?:\s|$)/iu.test(suffix);
}
function parseComputedFieldHeader(source, start, end) {
    const verb = readWord(source, start, end);
    if (!verb || verb.value.toLowerCase() !== 'put') {
        return undefined;
    }
    const fieldArticle = readWord(source, verb.end, end);
    if (!fieldArticle || !articles.has(fieldArticle.value.toLowerCase())) {
        return undefined;
    }
    const possessiveMarker = findStructureAccessMarkers(source, { start: fieldArticle.end, end }).find(marker => isPossessiveStructureAccessMarker(source.slice(marker.start, marker.end)));
    if (!possessiveMarker) {
        return undefined;
    }
    const returnMarker = findWord(source, possessiveMarker.end, end, 'into');
    if (!returnMarker) {
        return undefined;
    }
    const nameRange = trimRange(source, possessiveMarker.end, returnMarker.start);
    const structureRange = trimRange(source, fieldArticle.end, possessiveMarker.start);
    const returnArticle = readWord(source, returnMarker.end, end);
    if (nameRange.start === nameRange.end ||
        structureRange.start === structureRange.end ||
        !returnArticle ||
        !indefiniteArticles.has(returnArticle.value.toLowerCase())) {
        return undefined;
    }
    return {
        name: createTypeReference(source, nameRange),
        structureType: createTypeReference(source, structureRange),
        globalVariable: definiteArticles.has(fieldArticle.value.toLowerCase())
            ? createTypeReference(source, structureRange)
            : undefined,
        returnMarker
    };
}
function maskParenthesizedGroups(source, start, end) {
    const firstGroup = source.indexOf('(', start);
    if (firstGroup === -1 || firstGroup >= end) {
        return source;
    }
    const header = source.slice(start, end);
    const characters = header.split('');
    let depth = 0;
    for (let index = 0; index < header.length; index++) {
        if (header[index] === '(') {
            depth++;
        }
        if (depth > 0) {
            if (header[index] !== '\n' && header[index] !== '\r') {
                characters[index] = ' ';
            }
        }
        if (header[index] === ')' && depth > 0) {
            depth--;
        }
    }
    return source.slice(0, start) + characters.join('') + source.slice(end);
}
function findHeaderTerminator(source, start) {
    let depth = 0;
    for (let index = start; index < source.length; index++) {
        if (source[index] === '(') {
            depth++;
        }
        else if (source[index] === ')' && depth > 0) {
            depth--;
        }
        else if (depth === 0 && (source[index] === ':' || source[index] === ';')) {
            return index;
        }
    }
    return -1;
}
function getParenthesisDepth(source, start, end, initialDepth = 0) {
    let depth = initialDepth;
    let inString = false;
    for (let index = start; index < end; index++) {
        const character = source[index];
        if (inString) {
            if (character === '"' && source[index + 1] === '"') {
                index++;
            }
            else if (character === '"') {
                inString = false;
            }
            continue;
        }
        if (character === '"') {
            inString = true;
        }
        else if (character === '(') {
            depth++;
        }
        else if (character === ')' && depth > 0) {
            depth--;
        }
    }
    return depth;
}
function findTrailingParentheticalQualifier(source, start, end) {
    let cursor = end - 1;
    while (cursor >= start && /\s/u.test(source[cursor])) {
        cursor--;
    }
    if (source[cursor] !== ')') {
        return undefined;
    }
    let suffixStart = cursor + 1;
    while (cursor >= start && source[cursor] === ')') {
        let depth = 0;
        let groupStart = -1;
        for (let index = cursor; index >= start; index--) {
            if (source[index] === ')') {
                depth++;
            }
            else if (source[index] === '(') {
                depth--;
                if (depth === 0) {
                    groupStart = index;
                    break;
                }
            }
        }
        if (groupStart === -1) {
            return undefined;
        }
        suffixStart = groupStart;
        cursor = groupStart - 1;
        while (cursor >= start && /\s/u.test(source[cursor])) {
            cursor--;
        }
    }
    return {
        start: suffixStart,
        text: normalizeTypeName(source.slice(suffixStart, end))
    };
}
function parseRoutineDeclarations(source, diagnostics) {
    const headerPattern = /(?:(routine|function)\s+)?to(?:\s+(decide)\s+(if))?/giu;
    const headers = [];
    const quotedRanges = findQuotedRanges(source, {
        start: 0,
        end: source.length
    });
    let quotedRangeIndex = 0;
    let match;
    let parenthesisScanOffset = 0;
    let parenthesisDepth = 0;
    while ((match = headerPattern.exec(source))) {
        const lineStart = source.lastIndexOf('\n', match.index - 1) + 1;
        if (source.slice(lineStart, match.index).trim().length > 0) {
            continue;
        }
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= match.index) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange &&
            match.index >= quotedRange.start &&
            match.index < quotedRange.end) {
            headerPattern.lastIndex = quotedRange.end;
            continue;
        }
        parenthesisDepth = getParenthesisDepth(source, parenthesisScanOffset, match.index, parenthesisDepth);
        parenthesisScanOffset = match.index;
        if (parenthesisDepth > 0) {
            continue;
        }
        const headerEnd = findHeaderTerminator(source, headerPattern.lastIndex);
        if (headerEnd === -1) {
            continue;
        }
        const qualifier = findTrailingParentheticalQualifier(source, headerPattern.lastIndex, headerEnd);
        const syntaxSource = maskParenthesizedGroups(source, headerPattern.lastIndex, headerEnd);
        const isBooleanFunction = Boolean(match[2]);
        const negativeHeaderWord = isBooleanFunction
            ? findWord(syntaxSource, headerPattern.lastIndex, headerEnd, 'not')
            : undefined;
        if (negativeHeaderWord) {
            diagnostics.push({
                message: '"not" cannot be part of a boolean function header.',
                range: negativeHeaderWord
            });
        }
        const headerSyntaxSource = isBooleanFunction
            ? maskWordInRange(syntaxSource, { start: headerPattern.lastIndex, end: headerEnd }, 'not')
            : syntaxSource;
        const firstHeaderWordStart = skipWhitespace(headerSyntaxSource, headerPattern.lastIndex, headerEnd);
        const firstHeaderWord = readWord(headerSyntaxSource, firstHeaderWordStart, headerEnd);
        const isCompatible = firstHeaderWord?.value.toLowerCase() ===
            'compatibly';
        const routineNameStart = isCompatible
            ? firstHeaderWord.end
            : headerPattern.lastIndex;
        const returningMarker = findWord(headerSyntaxSource, headerPattern.lastIndex, headerEnd, 'returning');
        const signatureEnd = Math.min(returningMarker?.start ?? headerEnd, qualifier?.start ?? headerEnd);
        const computedField = parseComputedFieldHeader(headerSyntaxSource, routineNameStart, headerEnd);
        const firstParameterArticle = computedField
            ? findAnyWord(headerSyntaxSource, computedField.returnMarker.end, signatureEnd, indefiniteArticles)
            : findAnyRoutineParameterArticle(headerSyntaxSource, routineNameStart, signatureEnd);
        const parameterArticle = firstParameterArticle;
        const predicateMarker = isBooleanFunction
            ? findAnyWord(headerSyntaxSource, parameterArticle?.end ?? routineNameStart, signatureEnd, routinePredicateWords)
            : undefined;
        const parameterStart = parameterArticle?.start;
        const parameterEnd = Math.min(returningMarker?.start ?? headerEnd, qualifier?.start ?? headerEnd);
        const trailingRoutineNameSuffix = parameterStart === undefined
            ? undefined
            : findTrailingRoutineNameSuffix(headerSyntaxSource, parameterStart, parameterEnd);
        const parameterContentEnd = trailingRoutineNameSuffix?.start ?? parameterEnd;
        const predicateTailArticle = predicateMarker
            ? findAnyWord(headerSyntaxSource, predicateMarker.end, parameterContentEnd, indefiniteArticles)
            : undefined;
        const predicateParameters = predicateMarker && parameterArticle
            ? [
                ...parseRoutineParameters(headerSyntaxSource, parameterArticle.start, predicateMarker.start, diagnostics),
                ...(predicateTailArticle
                    ? parseRoutineParameters(headerSyntaxSource, predicateTailArticle.start, parameterContentEnd, diagnostics)
                    : [])
            ]
            : undefined;
        const nameEnd = Math.min(parameterArticle
            ? parameterArticle.contractedPreposition
                ? parameterArticle.end
                : parameterArticle.start
            : headerEnd, returningMarker?.start ?? headerEnd, qualifier?.start ?? headerEnd);
        const nameRange = predicateMarker
            ? {
                start: predicateMarker.start,
                end: predicateTailArticle?.start ?? signatureEnd
            }
            : computedField
                ? trimRange(source, routineNameStart, computedField.returnMarker.start)
                : trimRange(source, routineNameStart, nameEnd);
        if (nameRange.start === nameRange.end) {
            diagnostics.push({
                message: 'Routine name is required.',
                range: { start: match.index, end: headerEnd }
            });
            headerPattern.lastIndex = headerEnd + 1;
            continue;
        }
        const contractedParameterName = parameterArticle?.contractedPreposition &&
            !computedField &&
            !predicateMarker
            ? `${headerSyntaxSource.slice(routineNameStart, parameterArticle.start).trim()} ${parameterArticle.contractedPreposition}`
            : undefined;
        const routineNameReference = contractedParameterName
            ? {
                ...createTypeReference(headerSyntaxSource, nameRange),
                name: contractedParameterName,
                normalizedName: normalizeRoutineName(contractedParameterName)
            }
            : createTypeReference(headerSyntaxSource, nameRange);
        for (const [reservedKeyword, displayName] of reservedStatementKeywordDisplayNames) {
            const reservedWord = findWord(headerSyntaxSource, nameRange.start, nameRange.end, reservedKeyword);
            if (!reservedWord) {
                continue;
            }
            diagnostics.push({
                message: `"${displayName}" is a reserved statement keyword and cannot be used in a routine name.`,
                range: reservedWord
            });
        }
        const parametersEnd = returningMarker?.start ?? headerEnd;
        const parameters = predicateParameters ?? (parameterStart !== undefined
            ? parseRoutineHeaderParameters(headerSyntaxSource, parameterStart, trailingRoutineNameSuffix?.start ?? parameterEnd, diagnostics)
            : []);
        if (parameterStart !== undefined && parameters.length === 0) {
            const parameterArticleMarker = parameterArticle;
            diagnostics.push({
                message: 'At least one parameter is required in the routine header.',
                range: parameterArticleMarker
                    ? { start: parameterArticleMarker.start, end: parameterArticleMarker.end }
                    : { start: parameterStart, end: parametersEnd }
            });
        }
        const returnParameter = returningMarker
            ? parseRoutineParameter(headerSyntaxSource, returningMarker.end, Math.min(headerEnd, qualifier?.start ?? headerEnd))
            : undefined;
        if (returningMarker && !returnParameter) {
            diagnostics.push({
                message: 'A return type is required after "returning".',
                range: { start: returningMarker.start, end: headerEnd }
            });
        }
        headers.push({
            name: {
                ...routineNameReference,
                qualifier: qualifier?.text
            },
            qualifier: qualifier?.text,
            parameters,
            trailingNameSuffix: trailingRoutineNameSuffix,
            computedField: computedField
                ? {
                    name: computedField.name,
                    structureType: computedField.structureType,
                    globalVariable: computedField.globalVariable
                }
                : undefined,
            returnParameter,
            annotation: match[1]?.toLowerCase(),
            isBooleanFunction,
            isCompatible,
            isPrimary: source[headerEnd] === ':',
            range: { start: match.index, end: headerEnd + 1 }
        });
        headerPattern.lastIndex = headerEnd + 1;
    }
    const declarations = [];
    let alternateHeaders = [];
    let previousEnd;
    for (const header of headers) {
        if (previousEnd !== undefined &&
            source.slice(previousEnd, header.range.start).trim().length > 0) {
            alternateHeaders = [];
        }
        previousEnd = header.range.end;
        if (!header.isPrimary) {
            alternateHeaders.push(header);
            continue;
        }
        for (const alternate of alternateHeaders) {
            if (hasEquivalentRoutineSignature(source, alternate, header)) {
                diagnostics.push({
                    message: 'Alternate routine header is semantically equivalent to the primary header.',
                    range: alternate.name.range
                });
            }
        }
        declarations.push({
            bindingId: `routine:${normalizeTypeName(source.slice(header.range.start, header.range.end))}`,
            name: header.name,
            qualifier: header.qualifier,
            alternateNames: alternateHeaders.map(alternate => ({
                ...alternate.name,
                qualifier: alternate.qualifier
            })),
            alternateParameters: alternateHeaders.map(alternate => alternate.parameters),
            parameterSeparators: [
                getHeaderRoutineParameterSeparators(source, header.parameters),
                ...alternateHeaders.map(alternate => getHeaderRoutineParameterSeparators(source, alternate.parameters))
            ],
            trailingNameSuffix: header.trailingNameSuffix
                ? source.slice(header.trailingNameSuffix.start, header.trailingNameSuffix.end)
                : undefined,
            alternateTrailingNameSuffixes: alternateHeaders.map(alternate => alternate.trailingNameSuffix
                ? source.slice(alternate.trailingNameSuffix.start, alternate.trailingNameSuffix.end)
                : undefined),
            parameters: header.parameters,
            preservedParameters: [],
            assignments: [],
            outputs: [],
            returnStatements: [],
            simpleInstructions: [],
            localVariables: [],
            conditionals: [],
            loopBlocks: [],
            statements: [],
            processes: [],
            loopInstructions: [],
            computedFieldAccesses: [],
            listSpecialFieldAccesses: [],
            computedField: header.computedField,
            returnParameter: header.returnParameter,
            calls: [],
            memoryAllocations: [],
            memoryDeallocations: [],
            annotation: header.annotation,
            isBooleanFunction: header.isBooleanFunction,
            isCompatible: header.isCompatible ||
                alternateHeaders.some(alternate => alternate.isCompatible),
            range: {
                start: alternateHeaders[0]?.range.start ?? header.range.start,
                end: header.range.end
            },
            bodyRange: { start: header.range.end, end: source.length }
        });
        alternateHeaders = [];
    }
    for (let index = 0; index < headers.length - 1; index++) {
        const header = headers[index];
        const nextHeader = headers[index + 1];
        const headersAreAdjacent = source.slice(header.range.end, nextHeader.range.start).trim().length === 0;
        if (!header.isPrimary || !headersAreAdjacent) {
            continue;
        }
        if (nextHeader.isPrimary) {
            diagnostics.push({
                message: 'Consecutive primary routine headers may leave the preceding routine without a body.',
                range: { start: header.range.end - 1, end: header.range.end },
                severity: 'hint'
            });
        }
        else {
            diagnostics.push({
                message: 'Alternate routine headers must end with ";"; use ":" only on the primary header.',
                range: { start: header.range.end - 1, end: header.range.end },
                severity: 'hint'
            });
        }
    }
    return declarations;
}
function hasEquivalentRoutineSignature(source, alternate, primary) {
    const alternateSuffix = alternate.trailingNameSuffix
        ? source.slice(alternate.trailingNameSuffix.start, alternate.trailingNameSuffix.end)
        : '';
    const primarySuffix = primary.trailingNameSuffix
        ? source.slice(primary.trailingNameSuffix.start, primary.trailingNameSuffix.end)
        : '';
    return normalizeRoutineName(alternate.name.name) === normalizeRoutineName(primary.name.name) &&
        alternate.qualifier === primary.qualifier &&
        alternate.parameters.length === primary.parameters.length &&
        alternate.parameters.every((parameter, index) => parameter.type.normalizedName === primary.parameters[index].type.normalizedName) &&
        normalizeRoutineName(alternateSuffix) === normalizeRoutineName(primarySuffix) &&
        areEquivalentRoutineParameterSeparators(getHeaderRoutineParameterSeparators(source, alternate.parameters), getHeaderRoutineParameterSeparators(source, primary.parameters));
}
function areEquivalentRoutineParameterSeparators(first, second) {
    return first.length === second.length &&
        first.every((separators, index) => separators.length === second[index].length &&
            separators.every((word, wordIndex) => normalizeRoutineSeparatorWord(word) ===
                normalizeRoutineSeparatorWord(second[index][wordIndex])));
}
function parseRoutineParameters(source, start, end, diagnostics) {
    const parameters = [];
    let parameterStart = skipWhitespace(source, start, end);
    while (parameterStart < end) {
        const separator = findRoutineParameterSeparator(source, parameterStart, end);
        const parameterEnd = separator?.start ?? end;
        const parameter = parseRoutineParameter(source, parameterStart, parameterEnd);
        if (!parameter) {
            diagnostics.push({
                message: 'Invalid routine parameter declaration.',
                range: trimRange(source, parameterStart, parameterEnd)
            });
        }
        else {
            parameters.push(parameter);
        }
        if (!separator) {
            break;
        }
        parameterStart = separator.nextStart;
    }
    return parameters;
}
function parseRoutineHeaderParameters(source, start, end, diagnostics) {
    return parseRoutineParameters(source, start, end, diagnostics);
}
function parseRoutineParameter(source, start, end) {
    const parameterStart = skipWhitespace(source, start, end);
    const article = readWord(source, parameterStart, end);
    const articleWord = article?.value.toLowerCase();
    if (!article ||
        !articleWord ||
        !indefiniteArticles.has(articleWord) &&
            !getContractedRoutineParameterArticle(articleWord)) {
        return undefined;
    }
    const markers = new Set([
        'called'
    ]);
    const marker = findAnyWord(source, article.end, end, markers);
    const typeRange = trimRange(source, article.end, marker?.start ?? end);
    const nameRange = marker
        ? trimRange(source, marker.end, end)
        : typeRange;
    if (typeRange.start === typeRange.end || nameRange.start === nameRange.end) {
        return undefined;
    }
    return {
        name: marker
            ? createTypeReference(source, nameRange)
            : createExpandedAnotherReference(source, article, nameRange),
        type: createTypeReference(source, typeRange),
        grammaticalNumber: pluralArticles.has(getContractedRoutineParameterArticle(articleWord)?.article ?? articleWord)
            ? 'plural'
            : 'singular'
    };
}
function findRoutineParameterSeparator(source, start, end) {
    const firstArticle = readWord(source, start, end);
    const firstIdentifierWord = firstArticle &&
        (indefiniteArticles.has(firstArticle.value.toLowerCase()) ||
            getContractedRoutineParameterArticle(firstArticle.value.toLowerCase()))
        ? readWord(source, firstArticle.end, end)
        : undefined;
    const commaIndex = source.indexOf(',', start);
    let separator = commaIndex !== -1 && commaIndex < end
        ? { start: commaIndex, nextStart: skipWhitespace(source, commaIndex + 1, end) }
        : undefined;
    const words = /[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        const word = match[0].toLowerCase();
        const isIndefiniteArticle = indefiniteArticles.has(word);
        const contractedArticle = getContractedRoutineParameterArticle(word);
        if (match.index === start &&
            (isIndefiniteArticle || contractedArticle)) {
            continue;
        }
        if (match.index === firstIdentifierWord?.start) {
            continue;
        }
        const nextWordStart = skipWhitespace(source, wordEnd, end);
        const nextWord = readWord(source, nextWordStart, end);
        const isDeNameEnder = word === 'of' &&
            nextWord !== undefined &&
            indefiniteArticles.has(nextWord.value.toLowerCase());
        const previousWord = source.slice(start, match.index).match(/\p{L}+\s*$/u)?.[0]
            .trim()
            .toLowerCase();
        const isParameterStart = isIndefiniteArticle &&
            match.index > start &&
            !reservedIdentifierWords.has(previousWord ?? '');
        if ((!routineNameDelimiters.has(word) &&
            !conjunctions.has(word) &&
            !isParameterStart &&
            !isDeNameEnder) ||
            isWordCharacter(match.index > start ? source[match.index - 1] : '') ||
            isWordCharacter(wordEnd < end ? source[wordEnd] : '') ||
            /\b(as|like)\s*$/iu.test(source.slice(start, match.index))) {
            continue;
        }
        if (separator && separator.start < match.index) {
            break;
        }
        if (isIndefiniteArticle) {
            separator = { start: match.index, nextStart: match.index };
            break;
        }
        if (contractedArticle && match.index > start) {
            separator = { start: match.index, nextStart: match.index };
            break;
        }
        if (isDeNameEnder) {
            separator = { start: match.index, nextStart: nextWordStart };
            break;
        }
        const nextParameter = findAnyRoutineParameterArticle(source, wordEnd, end);
        if (nextParameter) {
            separator = { start: match.index, nextStart: nextParameter.start };
            break;
        }
        if (word === 'or') {
            separator = { start: match.index, nextStart: end };
            break;
        }
    }
    return separator;
}
function findTrailingRoutineNameSuffix(source, start, end) {
    const firstIdentifierWords = new Set();
    let articleSearchStart = start;
    let article = findAnyRoutineParameterArticle(source, articleSearchStart, end);
    while (article) {
        const firstIdentifierWord = readWord(source, article.end, end);
        if (firstIdentifierWord) {
            firstIdentifierWords.add(firstIdentifierWord.start);
        }
        articleSearchStart = article.end;
        article = findAnyRoutineParameterArticle(source, articleSearchStart, end);
    }
    const words = /[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        if (firstIdentifierWords.has(match.index)) {
            continue;
        }
        const word = match[0].toLowerCase();
        if (indefiniteArticles.has(word) ||
            getContractedRoutineParameterArticle(word)) {
            continue;
        }
        if (!routineNameDelimiters.has(word)) {
            continue;
        }
        const wordEnd = match.index + match[0].length;
        const nextArticle = findAnyRoutineParameterArticle(source, wordEnd, end);
        if (!nextArticle) {
            return { start: match.index, end };
        }
    }
    return undefined;
}
function resolveRoutineParameters(source, routines, symbols, diagnostics) {
    for (const routine of routines) {
        const parameters = [
            ...routine.parameters,
            ...routine.alternateParameters.flat(),
            ...(routine.returnParameter ? [routine.returnParameter] : [])
        ];
        for (const parameter of parameters) {
            const typeText = source.slice(parameter.type.range.start, parameter.type.range.end);
            const words = [...typeText.matchAll(/\S+/gu)];
            let resolvedType;
            for (let firstWord = 0; firstWord < words.length; firstWord++) {
                const candidateName = words.slice(firstWord).map(word => word[0]).join(' ');
                if (!symbols.lookup(candidateName)) {
                    continue;
                }
                resolvedType = createTypeReference(source, {
                    start: parameter.type.range.start + words[firstWord].index,
                    end: parameter.type.range.end
                });
                break;
            }
            if (!resolvedType) {
                diagnostics.push({
                    message: `Unknown routine parameter type "${parameter.type.name}".`,
                    range: parameter.type.range
                });
                continue;
            }
            parameter.type = resolvedType;
        }
    }
}
function resolveComputedFields(routines, symbols, globalVariables, diagnostics) {
    for (const routine of routines) {
        const computedField = routine.computedField;
        if (!computedField) {
            continue;
        }
        if (computedField.globalVariable) {
            const owner = globalVariables.lookup(computedField.globalVariable.name);
            if (!owner) {
                diagnostics.push({
                    message: `Unknown computed field global variable "${computedField.globalVariable.name}".`,
                    range: computedField.globalVariable.range
                });
                continue;
            }
            if (!owner.typeName) {
                diagnostics.push({
                    message: `Global variable "${owner.name}" has no type and cannot own a computed field.`,
                    range: computedField.globalVariable.range
                });
                continue;
            }
            computedField.structureType = createSyntheticTypeReference(owner.typeName, computedField.globalVariable.range);
        }
        const structure = symbols.lookup(computedField.structureType.name);
        if (!structure) {
            diagnostics.push({
                message: `Unknown computed field structure type "${computedField.structureType.name}".`,
                range: computedField.structureType.range
            });
            continue;
        }
        if (symbols.getBaseTypeDistance(structure.name, 'record') === undefined) {
            diagnostics.push({
                message: `Type "${computedField.structureType.name}" is not a structure and cannot own a computed field.`,
                range: computedField.structureType.range
            });
        }
        if (routine.parameters.length !== 1) {
            diagnostics.push({
                message: 'A computed field routine must declare exactly one result parameter after "para".',
                range: routine.name.range
            });
            continue;
        }
        computedField.valueType = routine.parameters[0].type;
    }
}
function maskComments(source, diagnostics, commentRanges) {
    let characters;
    const ensureCharacters = () => {
        if (!characters) {
            characters = new Uint16Array(source.length);
            for (let index = 0; index < source.length; index++) {
                characters[index] = source.charCodeAt(index);
            }
        }
        return characters;
    };
    let inString = false;
    let inBlockComment = false;
    let blockCommentStart = -1;
    let parenthesisDepth = 0;
    let balancedParentheses = true;
    for (let index = 0; index < source.length; index++) {
        const character = source[index];
        const nextCharacter = source[index + 1];
        if (inBlockComment) {
            const maskedCharacters = ensureCharacters();
            if (character === ']') {
                maskedCharacters[index] = 32;
                inBlockComment = false;
                commentRanges.push({ start: blockCommentStart, end: index + 1 });
                blockCommentStart = -1;
            }
            else if (/[\p{Cc}]/u.test(character)) {
                diagnostics.push({
                    message: 'Non-printable characters are not allowed in comments.',
                    range: { start: index, end: index + 1 }
                });
                if (character !== '\n' && character !== '\r') {
                    maskedCharacters[index] = 32;
                }
            }
            else {
                maskedCharacters[index] = 32;
            }
            continue;
        }
        if (inString) {
            if (character === '"' && nextCharacter === '"') {
                index++;
                continue;
            }
            if (character === '"') {
                inString = false;
            }
            continue;
        }
        if (character === '"') {
            inString = true;
            continue;
        }
        if (character === '[') {
            ensureCharacters()[index] = 32;
            inBlockComment = true;
            blockCommentStart = index;
            continue;
        }
        if (character === '\\') {
            const maskedCharacters = ensureCharacters();
            maskedCharacters[index] = 32;
            const commentStart = index;
            for (; index < source.length; index++) {
                const commentCharacter = source[index];
                if (commentCharacter === '\n' || commentCharacter === '\r') {
                    break;
                }
                if (/[\p{Cc}]/u.test(commentCharacter)) {
                    diagnostics.push({
                        message: 'Non-printable characters are not allowed in comments.',
                        range: { start: index, end: index + 1 }
                    });
                }
                maskedCharacters[index] = 32;
            }
            commentRanges.push({
                start: commentStart,
                end: index < source.length ? index : source.length
            });
            continue;
        }
        if (character === '(') {
            parenthesisDepth++;
        }
        else if (character === ')') {
            if (parenthesisDepth === 0) {
                balancedParentheses = false;
            }
            else {
                parenthesisDepth--;
            }
        }
    }
    if (blockCommentStart !== -1) {
        commentRanges.push({
            start: blockCommentStart,
            end: source.length
        });
    }
    const maskedCharacters = characters;
    if (!maskedCharacters) {
        return {
            source,
            complete: !inString && !inBlockComment &&
                parenthesisDepth === 0 && balancedParentheses
        };
    }
    const chunks = [];
    const chunkSize = 8192;
    for (let start = 0; start < maskedCharacters.length; start += chunkSize) {
        chunks.push(String.fromCharCode(...maskedCharacters.subarray(start, Math.min(start + chunkSize, maskedCharacters.length))));
    }
    return {
        source: chunks.join(''),
        complete: !inString && !inBlockComment &&
            parenthesisDepth === 0 && balancedParentheses
    };
}
function parseGlobalVariableDeclaration(source, segmentStart, periodIndex, diagnostics) {
    let contentStart = segmentStart;
    while (contentStart < periodIndex && /\s/u.test(source[contentStart])) {
        contentStart++;
    }
    const article = readWord(source, contentStart, periodIndex);
    if (!article || !definiteArticles.has(article.value.toLowerCase())) {
        return undefined;
    }
    const operator = findOperator(source, article.end, periodIndex);
    if (!operator) {
        return undefined;
    }
    const nameRange = trimRange(source, article.end, operator.start);
    if (nameRange.start === nameRange.end) {
        return undefined;
    }
    if (operator.value === 'has') {
        const parsedFields = parseFields(source, operator.end, periodIndex);
        if (!parsedFields) {
            return undefined;
        }
        diagnostics.push(...parsedFields.diagnostics);
        return {
            kind: 'global-variable-declaration',
            name: createTypeReference(source, nameRange),
            type: createSyntheticTypeReference('record', {
                start: operator.start,
                end: operator.end
            }),
            fields: parsedFields.fields,
            article: article.value.toLowerCase(),
            operator: operator.value,
            range: { start: contentStart, end: periodIndex + 1 }
        };
    }
    const typeArticle = readWord(source, operator.end, periodIndex);
    const hasExplicitType = Boolean(typeArticle && indefiniteArticles.has(typeArticle.value.toLowerCase()));
    let type;
    let initializer;
    let inferredTypeName;
    if (hasExplicitType && typeArticle) {
        const fieldsKeyword = findWord(source, typeArticle.end, periodIndex, 'with');
        const initializerMarker = findEqualTo(source, fieldsKeyword?.start ?? typeArticle.end, periodIndex);
        const typeRange = trimRange(source, typeArticle.end, fieldsKeyword?.start ?? initializerMarker?.start ?? periodIndex);
        if (typeRange.start === typeRange.end) {
            return undefined;
        }
        type = createTypeReference(source, typeRange);
        let fields;
        if (fieldsKeyword) {
            const fieldsEnd = initializerMarker?.start ?? periodIndex;
            const parsedFields = parseFields(source, fieldsKeyword.end, fieldsEnd);
            if (!parsedFields) {
                return undefined;
            }
            fields = parsedFields.fields;
            diagnostics.push(...parsedFields.diagnostics);
        }
        if (initializerMarker) {
            const initializerRange = trimRange(source, initializerMarker.end, periodIndex);
            initializer = parseGlobalVariableInitializer(source, initializerRange);
            if (!initializer) {
                diagnostics.push({
                    message: 'Invalid global variable initializer.',
                    range: initializerRange
                });
            }
        }
        return {
            kind: 'global-variable-declaration',
            name: createTypeReference(source, nameRange),
            type,
            fields,
            initializer,
            article: article.value.toLowerCase(),
            operator: operator.value,
            range: { start: contentStart, end: periodIndex + 1 }
        };
    }
    else {
        const initializerRange = trimRange(source, operator.end, periodIndex);
        initializer = parseGlobalVariableInitializer(source, initializerRange);
        if (!initializer) {
            diagnostics.push({
                message: 'Invalid global variable initializer.',
                range: initializerRange
            });
        }
        else {
            inferredTypeName = inferGlobalVariableTypeName(initializer);
        }
    }
    return {
        kind: 'global-variable-declaration',
        name: createTypeReference(source, nameRange),
        type,
        inferredTypeName,
        initializer,
        article: article.value.toLowerCase(),
        operator: operator.value,
        range: { start: contentStart, end: periodIndex + 1 }
    };
}
function inferGlobalVariableTypeName(literal) {
    switch (literal.kind) {
        case 'integer':
            return 'number';
        case 'fraction':
        case 'mixed':
            return 'fraction';
        case 'hexadecimal':
            return 'hex string';
        case 'string':
            return 'string';
        case 'null':
            return undefined;
        case 'scalar':
            return literal.scalarType?.name;
    }
}
function parseGlobalVariableInitializer(source, range) {
    return parseGlobalVariableLiteral(source, range) ??
        parseGlobalVariableScalarLiteral(source, range);
}
function parseGlobalVariableScalarLiteral(source, range) {
    const text = source.slice(range.start, range.end);
    const match = /^([+-]?\d+(?:[+-][+-]?\d+\/[+-]?\d+|\/[+-]?\d+)?)(\s+)([\s\S]+)$/u.exec(text);
    if (!match) {
        return undefined;
    }
    const numericEnd = range.start + match[1].length;
    const numericLiteral = parseGlobalVariableLiteral(source, {
        start: range.start,
        end: numericEnd
    });
    if (!numericLiteral ||
        !['integer', 'fraction', 'mixed'].includes(numericLiteral.kind)) {
        return undefined;
    }
    const scalarTypeRange = trimRange(source, numericEnd + match[2].length, range.end);
    if (scalarTypeRange.start === scalarTypeRange.end) {
        return undefined;
    }
    return {
        kind: 'scalar',
        text,
        range,
        scalarType: createTypeReference(source, scalarTypeRange)
    };
}
function findDeclarationPeriod(source, start) {
    let inString = false;
    let parenthesisDepth = 0;
    for (let index = start; index < source.length; index++) {
        if (source[index] === '"') {
            if (!inString) {
                inString = true;
                continue;
            }
            if (source[index + 1] === '"') {
                if (source[index + 2] === '.' &&
                    (index + 3 === source.length || /\s/u.test(source[index + 3]))) {
                    inString = false;
                    index++;
                    continue;
                }
                index++;
                continue;
            }
            inString = false;
            continue;
        }
        if (inString) {
            continue;
        }
        if (source[index] === '(') {
            parenthesisDepth++;
            continue;
        }
        if (source[index] === ')' && parenthesisDepth > 0) {
            parenthesisDepth--;
            continue;
        }
        if (source[index] === '.' && parenthesisDepth === 0) {
            return index;
        }
    }
    return -1;
}
function findEqualTo(source, start, end) {
    const match = /\bequal\s+to\b/iu.exec(source.slice(start, end));
    if (!match) {
        return undefined;
    }
    const matchStart = start + match.index;
    return { start: matchStart, end: matchStart + match[0].length };
}
function parseGlobalVariableLiteral(source, range) {
    const text = source.slice(range.start, range.end);
    if (nullLiteralWords.has(normalizeTypeName(text))) {
        return { kind: 'null', text, range };
    }
    if (/^[+-]?\d+$/u.test(text)) {
        const value = Number(text);
        return Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647
            ? { kind: 'integer', text, range }
            : undefined;
    }
    const mixed = /^([+-]?\d+)[+-]([+-]?\d+)\/([+-]?\d+)$/u.exec(text);
    if (mixed) {
        return mixed.slice(1).every(isSigned32BitInteger)
            ? { kind: 'mixed', text, range }
            : undefined;
    }
    const fraction = /^([+-]?\d+)\/([+-]?\d+)$/u.exec(text);
    if (fraction) {
        return fraction.slice(1).every(isSigned32BitInteger)
            ? { kind: 'fraction', text, range }
            : undefined;
    }
    if (/^\$[a-f\d]+$/iu.test(text)) {
        return { kind: 'hexadecimal', text, range };
    }
    if (isValidStringLiteral(text)) {
        return { kind: 'string', text, range };
    }
    return undefined;
}
function getOutOfRangeIntegerLiteralRange(source, range) {
    const text = source.slice(range.start, range.end);
    if (!/^[+-]?\d+$/u.test(text)) {
        return undefined;
    }
    const value = BigInt(text);
    return value < -2147483648n || value > 2147483647n
        ? range
        : undefined;
}
function isSigned32BitInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= -2147483648 && number <= 2147483647;
}
function isValidStringLiteral(text) {
    if (text.length < 2 || text[0] !== '"' || text[text.length - 1] !== '"') {
        return false;
    }
    const hasEscapedQuoteAndTerminator = text.endsWith('""') && !text.endsWith('"""');
    const contentEnd = hasEscapedQuoteAndTerminator ? text.length - 2 : text.length - 1;
    for (let index = 1; index < contentEnd; index++) {
        const character = text[index];
        if (/[\p{Cc}]/u.test(character)) {
            return false;
        }
        if (character === '"') {
            if (text[index + 1] !== '"' || index + 1 >= contentEnd) {
                return false;
            }
            index++;
        }
    }
    return true;
}
function validateGlobalVariableTypes(declarations, symbols, diagnostics) {
    for (const declaration of declarations) {
        if (!declaration.type || symbols.lookup(declaration.type.name)) {
            continue;
        }
        diagnostics.push({
            message: `Unknown global variable type "${declaration.type.name}".`,
            range: declaration.type.range
        });
    }
}
function normalizeGlobalVariableScalarTypes(declarations, symbols) {
    for (const declaration of declarations) {
        const initializer = declaration.initializer;
        const scalarTypeReference = initializer?.scalarType;
        if (initializer?.kind !== 'scalar' ||
            !scalarTypeReference) {
            continue;
        }
        const scalarType = symbols.lookup(scalarTypeReference.name);
        if (!scalarType?.isScalar) {
            if (!declaration.type) {
                declaration.inferredTypeName = undefined;
            }
            continue;
        }
        initializer.scalarType = createSyntheticTypeReference(scalarType.name, scalarTypeReference.range);
        if (!declaration.type) {
            declaration.inferredTypeName = scalarType.name;
        }
    }
}
function validateGlobalVariableInitializers(declarations, symbols, diagnostics) {
    for (const declaration of declarations) {
        const initializer = declaration.initializer;
        if (initializer?.kind !== 'scalar') {
            continue;
        }
        const scalarType = initializer.scalarType &&
            symbols.lookup(initializer.scalarType.name);
        if (scalarType?.isScalar) {
            continue;
        }
        diagnostics.push({
            message: 'Invalid global variable initializer.',
            range: initializer.range
        });
        if (!declaration.type) {
            declaration.inferredTypeName = undefined;
        }
    }
}
function validateBaseTypes(declarations, symbols, diagnostics) {
    for (const declaration of declarations) {
        if (symbols.lookup(declaration.baseType.name)) {
            continue;
        }
        diagnostics.push({
            message: `Unknown base type "${declaration.baseType.name}".`,
            range: declaration.baseType.range
        });
    }
}
function resolveFields(source, declarations, symbols, diagnostics) {
    for (const declaration of declarations) {
        const ownerTypeName = 'baseType' in declaration
            ? declaration.name.name
            : declaration.type?.name;
        const isListType = ownerTypeName !== undefined &&
            symbols.getBaseTypeDistance(ownerTypeName, 'thing') !== undefined;
        const fields = declaration.fields?.filter((field) => field.kind === 'named') ?? [];
        const fieldNames = new Map();
        for (const field of fields) {
            let resolvedType;
            if (field.usesTypeAlias) {
                const aliasRange = field.name.range;
                const atMarker = findWord(source, aliasRange.start, aliasRange.end, 'at');
                const referenceTypeArticle = atMarker
                    ? readWord(source, atMarker.end, aliasRange.end)
                    : undefined;
                const typeAliasEnd = referenceTypeArticle?.value.toLowerCase() === 'the'
                    ? atMarker?.start ?? aliasRange.end
                    : aliasRange.end;
                const typeAliasRange = trimRange(source, aliasRange.start, typeAliasEnd);
                const words = [
                    ...source.slice(typeAliasRange.start, typeAliasRange.end)
                        .matchAll(/\S+/gu)
                ];
                for (const word of words) {
                    const typeStart = typeAliasRange.start + word.index;
                    const candidateName = source.slice(typeStart, typeAliasRange.end);
                    if (!symbols.lookup(candidateName)) {
                        continue;
                    }
                    resolvedType = createTypeReference(source, {
                        start: typeStart,
                        end: typeAliasRange.end
                    });
                    break;
                }
                if (!resolvedType && isListType) {
                    for (let lastWord = words.length - 1; lastWord >= 0; lastWord--) {
                        const candidateName = words.slice(0, lastWord + 1).map(word => word[0]).join(' ');
                        if (!symbols.lookup(candidateName)) {
                            continue;
                        }
                        const typeEnd = field.name.range.start +
                            words[lastWord].index +
                            words[lastWord][0].length;
                        resolvedType = createTypeReference(source, {
                            start: field.name.range.start,
                            end: typeEnd
                        });
                        break;
                    }
                }
                if (!resolvedType) {
                    diagnostics.push({
                        message: `No type matches field alias "${field.name.name}".`,
                        range: field.name.range
                    });
                }
                else {
                    field.type = resolvedType;
                }
            }
            else if (symbols.lookup(field.type.name)) {
                resolvedType = field.type;
            }
            else {
                diagnostics.push({
                    message: `Unknown field type "${field.type.name}".`,
                    range: field.type.range
                });
            }
            const fieldName = normalizeTypeName(field.name.name);
            if (fieldNames.has(fieldName)) {
                diagnostics.push({
                    message: `Duplicate field name "${field.name.name}".`,
                    range: field.name.range
                });
            }
            else {
                fieldNames.set(fieldName, field.name);
            }
        }
    }
}
function validateUnionTargets(declarations, diagnostics) {
    for (const declaration of declarations) {
        const ownerTypeName = 'baseType' in declaration
            ? declaration.name.name
            : declaration.type?.name ?? declaration.inferredTypeName ?? declaration.name.name;
        const fields = declaration.fields ?? [];
        const fieldNames = new Map();
        for (const field of fields) {
            if (field.name) {
                fieldNames.set(normalizeTypeName(field.name.name), field.name);
            }
        }
        for (const field of fields) {
            if (field.kind !== 'named' || !field.unionTarget) {
                continue;
            }
            if (fieldNames.has(normalizeTypeName(field.unionTarget.name))) {
                continue;
            }
            const suggestion = findClosestFieldName(normalizeTypeName(field.unionTarget.name), [...fieldNames.values()]);
            diagnostics.push({
                message: `Invalid variant record: field "${field.unionTarget.name}" was not found in structure "${ownerTypeName}".${suggestion ? ` Did you mean "${suggestion.name}"?` : ''}`,
                range: field.unionTarget.range
            });
        }
    }
}
function findClosestFieldName(target, candidates) {
    let closest;
    let minimumDistance = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
        const candidateName = normalizeTypeName(candidate.name);
        const distance = getEditDistance(target, candidateName);
        if (distance < minimumDistance) {
            minimumDistance = distance;
            closest = candidate;
        }
    }
    return minimumDistance <= Math.max(2, Math.floor(target.length / 4))
        ? closest
        : undefined;
}
function getEditDistance(first, second) {
    let previousRow = Array.from({ length: second.length + 1 }, (_, index) => index);
    for (let firstIndex = 1; firstIndex <= first.length; firstIndex++) {
        const currentRow = [firstIndex];
        for (let secondIndex = 1; secondIndex <= second.length; secondIndex++) {
            currentRow[secondIndex] = Math.min(currentRow[secondIndex - 1] + 1, previousRow[secondIndex] + 1, previousRow[secondIndex - 1] +
                Number(first[firstIndex - 1] !== second[secondIndex - 1]));
        }
        previousRow = currentRow;
    }
    return previousRow[second.length];
}
function parseFraction(fraction) {
    const [numerator, denominator = '1'] = fraction.split('/');
    return [BigInt(numerator), BigInt(denominator)];
}
function formatFraction(numerator, denominator) {
    const divisor = greatestCommonDivisor(numerator, denominator);
    return `${numerator / divisor}/${denominator / divisor}`;
}
function greatestCommonDivisor(first, second) {
    let a = first < 0n ? -first : first;
    let b = second < 0n ? -second : second;
    while (b !== 0n) {
        [a, b] = [b, a % b];
    }
    return a || 1n;
}
function findTypeReferenceAtOffset(parsedDocument, offset) {
    for (const declaration of parsedDocument.declarations) {
        const declarationReferences = [
            declaration.name,
            declaration.baseType,
            declaration.pointedType
        ];
        for (const reference of declarationReferences) {
            if (!reference) {
                continue;
            }
            if (offset >= reference.range.start && offset <= reference.range.end) {
                return reference;
            }
        }
        for (const field of declaration.fields ?? []) {
            if (field.kind === 'byte-array') {
                if (offset >= field.elementType.range.start && offset <= field.elementType.range.end) {
                    return field.elementType;
                }
                continue;
            }
            if (offset >= field.name.range.start && offset <= field.name.range.end) {
                return parsedDocument.symbols.lookup(field.name.name)
                    ? field.name
                    : field.type;
            }
            if (offset >= field.type.range.start && offset <= field.type.range.end) {
                return field.type;
            }
        }
    }
    for (const declaration of parsedDocument.globalVariables) {
        if (declaration.type &&
            offset >= declaration.type.range.start &&
            offset <= declaration.type.range.end) {
            return declaration.type;
        }
        for (const field of declaration.fields ?? []) {
            if (field.kind === 'byte-array') {
                if (offset >= field.elementType.range.start && offset <= field.elementType.range.end) {
                    return field.elementType;
                }
                continue;
            }
            if (offset >= field.name.range.start && offset <= field.name.range.end) {
                return parsedDocument.symbols.lookup(field.name.name)
                    ? field.name
                    : field.type;
            }
            if (offset >= field.type.range.start && offset <= field.type.range.end) {
                return field.type;
            }
        }
    }
    for (const routine of parsedDocument.routines) {
        for (const allocation of routine.memoryAllocations) {
            if (!allocation.variableAccess &&
                offset >= allocation.type.range.start &&
                offset <= allocation.type.range.end) {
                return allocation.type;
            }
        }
        for (const deallocation of routine.memoryDeallocations) {
            if (!deallocation.variableAccess &&
                offset >= deallocation.type.range.start &&
                offset <= deallocation.type.range.end) {
                return deallocation.type;
            }
        }
        for (const localVariable of routine.localVariables) {
            if (offset >= localVariable.type.range.start &&
                offset <= localVariable.type.range.end) {
                return localVariable.type;
            }
        }
        for (const parameter of [
            ...routine.parameters,
            ...(routine.returnParameter ? [routine.returnParameter] : [])
        ]) {
            if (offset >= parameter.type.range.start &&
                offset <= parameter.type.range.end) {
                return parameter.type;
            }
        }
        for (const call of routine.calls) {
            const callTypeReference = call.typeReferences?.find(reference => offset >= reference.range.start &&
                offset <= reference.range.end);
            if (callTypeReference) {
                return callTypeReference;
            }
            if (call.addressType &&
                offset >= call.addressType.range.start &&
                offset <= call.addressType.range.end) {
                return call.addressType;
            }
            for (const localVariable of call.localVariables ?? []) {
                if (offset >= localVariable.type.range.start &&
                    offset <= localVariable.type.range.end) {
                    return localVariable.type;
                }
            }
        }
        for (const process of routine.processes) {
            const returnType = process.returnVariable?.type;
            if (returnType &&
                offset >= returnType.range.start &&
                offset <= returnType.range.end) {
                return returnType;
            }
        }
    }
    return undefined;
}
const parsedReferencesCache = new WeakMap();
const fieldOwnersByDocument = new WeakMap();
function invalidateParsedDocumentReferences(parsed) {
    parsedReferencesCache.delete(parsed);
    fieldOwnersByDocument.delete(parsed);
}
function getParsedReferences(parsed, onProfile) {
    const startedAt = onProfile ? node_perf_hooks_1.performance.now() : 0;
    const cachedReferences = parsedReferencesCache.get(parsed);
    if (cachedReferences) {
        if (onProfile) {
            onProfile({
                durationMs: node_perf_hooks_1.performance.now() - startedAt,
                references: cachedReferences.length,
                cacheHit: true
            });
        }
        return cachedReferences;
    }
    const references = [];
    const add = (kind, name, range, options = {}) => {
        if (range.start >= range.end) {
            return;
        }
        references.push({
            kind,
            name: normalizeTypeName(name),
            range,
            ...options
        });
    };
    const addType = (reference, declaration = false) => {
        if (!reference) {
            return;
        }
        const symbol = parsed.symbols.lookup(reference.name);
        add('type', symbol?.normalizedName ?? reference.name, reference.range, { declaration });
    };
    const addFields = (fields, ownerTypeName) => {
        for (const field of fields ?? []) {
            if (field.kind === 'byte-array') {
                if (field.name) {
                    add('field', field.name.name, field.name.range, {
                        container: normalizeTypeName(ownerTypeName),
                        declaration: true
                    });
                }
                addType(field.elementType);
                continue;
            }
            add('field', field.name.name, field.name.range, {
                container: normalizeTypeName(ownerTypeName),
                declaration: true
            });
            addType(field.type);
            if (field.unionTarget) {
                add('field', field.unionTarget.name, field.unionTarget.range, {
                    container: normalizeTypeName(ownerTypeName)
                });
            }
        }
    };
    const addVariableAccesses = (accesses, routine) => {
        for (const access of accesses ?? []) {
            const variable = findRoutineVariable(routine, access.reference.normalizedName);
            const preserved = routine.preservedParameters.find(candidate => normalizeTypeName(candidate.originalName) ===
                access.reference.normalizedName);
            const canonicalName = variable?.name.name ?? access.reference.name;
            add('variable', canonicalName, access.reference.range, {
                scope: preserved
                    ? preserved.scope
                    : access.scope === undefined
                        ? undefined
                        : routine.range.start
            });
        }
    };
    const addFieldAccesses = (accesses, ownerTypeName) => {
        for (const access of accesses ?? []) {
            const name = access.target.name;
            if (name) {
                add('field', name.name, access.reference.range, {
                    container: normalizeTypeName(access.container ??
                        ownerTypeName ??
                        findFieldOwner(access.target, parsed) ??
                        '')
                });
            }
        }
    };
    const addComputedFieldAccesses = (accesses) => {
        for (const access of accesses ?? []) {
            const field = access.target.computedField;
            if (!field) {
                continue;
            }
            add('field', field.name.name, access.reference.range, {
                container: normalizeTypeName(field.structureType.name)
            });
        }
    };
    for (const declaration of parsed.declarations) {
        add('type', declaration.name.name, declaration.name.range, { declaration: true });
        addType(declaration.baseType);
        addType(declaration.pointedType);
        addFields(declaration.fields, declaration.name.name);
    }
    for (const declaration of parsed.globalVariables) {
        add('variable', declaration.name.name, declaration.name.range, { declaration: true });
        addType(declaration.type);
        addType(declaration.initializer?.scalarType);
        addFields(declaration.fields, declaration.type?.name ?? declaration.inferredTypeName ?? '');
    }
    const routineSymbolId = (routine) => routine.bindingId ?? `routine:${JSON.stringify([
        routine.name.normalizedName,
        normalizeTypeName(routine.qualifier ?? ''),
        routine.parameters.map(parameter => parameter.type.normalizedName),
        routine.range.start,
        routine.range.end
    ])}`;
    for (const routine of parsed.routines) {
        const routineName = normalizeTypeName(routine.name.name);
        const symbolId = routineSymbolId(routine);
        add('routine', routineName, routine.name.range, {
            declaration: true,
            symbolId
        });
        for (const alias of routine.alternateNames) {
            add('routine', routineName, alias.range, {
                declaration: true,
                symbolId
            });
        }
        for (const parameter of routine.parameters) {
            add('variable', parameter.name.name, parameter.name.range, {
                scope: routine.range.start,
                declaration: true
            });
            addType(parameter.type);
        }
        for (const parameter of routine.alternateParameters.flat()) {
            addType(parameter.type);
        }
        if (routine.returnParameter) {
            add('variable', routine.returnParameter.name.name, routine.returnParameter.name.range, {
                scope: routine.range.start,
                declaration: true
            });
            addType(routine.returnParameter.type);
        }
        for (const variable of routine.localVariables) {
            add('variable', variable.name.name, variable.name.range, {
                scope: routine.range.start,
                declaration: true
            });
            addType(variable.type);
        }
        for (const preserved of routine.preservedParameters) {
            if (preserved.copyRange) {
                add('variable', preserved.parameter.name.name, preserved.copyRange, preserved.scope === undefined ? {} : { scope: preserved.scope });
            }
        }
        if (routine.computedField) {
            add('field', routine.computedField.name.name, routine.computedField.name.range, {
                container: normalizeTypeName(routine.computedField.structureType.name),
                declaration: true
            });
            addType(routine.computedField.structureType);
            addType(routine.computedField.valueType);
        }
        for (const assignment of routine.assignments) {
            addVariableAccesses(assignment.variableAccesses, routine);
            addFieldAccesses(assignment.fieldAccesses);
        }
        for (const returnStatement of routine.returnStatements) {
            addVariableAccesses(returnStatement.variableAccesses, routine);
        }
        for (const output of routine.outputs) {
            addVariableAccesses(output.variableAccesses, routine);
            addFieldAccesses(output.fieldAccesses);
        }
        for (const call of routine.calls) {
            if (call.target) {
                add('routine', call.target.name.name, call.name.range, {
                    symbolId: routineSymbolId(call.target)
                });
            }
            addType(call.addressType);
            call.typeReferences?.forEach(reference => addType(reference));
            addVariableAccesses(call.variableAccesses, routine);
            addFieldAccesses(call.fieldAccesses);
            addComputedFieldAccesses(call.computedFieldAccesses);
        }
        for (const allocation of routine.memoryAllocations) {
            addType(allocation.variableAccess ? undefined : allocation.type);
            addVariableAccesses(allocation.variableAccess ? [allocation.variableAccess] : undefined, routine);
        }
        for (const deallocation of routine.memoryDeallocations) {
            addType(deallocation.variableAccess ? undefined : deallocation.type);
            addVariableAccesses(deallocation.variableAccess ? [deallocation.variableAccess] : undefined, routine);
            addFieldAccesses(deallocation.fieldAccesses);
        }
        for (const process of routine.processes) {
            addVariableAccesses(process.variableAccesses, routine);
            addFieldAccesses(process.fieldAccesses);
            addComputedFieldAccesses(process.computedFieldAccesses);
        }
        for (const instruction of routine.simpleInstructions) {
            addVariableAccesses(instruction.variableAccesses, routine);
        }
        for (const access of routine.listSpecialFieldAccesses) {
            add('type', access.elementType.name, access.reference.range);
            addType(access.elementType);
        }
        addComputedFieldAccesses(routine.computedFieldAccesses);
    }
    parsedReferencesCache.set(parsed, references);
    if (onProfile) {
        onProfile({
            durationMs: node_perf_hooks_1.performance.now() - startedAt,
            references: references.length,
            cacheHit: false
        });
    }
    return references;
}
function findFieldOwner(field, parsed) {
    let owners = fieldOwnersByDocument.get(parsed);
    if (!owners) {
        owners = new WeakMap();
        for (const declaration of parsed.declarations) {
            for (const declaredField of declaration.fields ?? []) {
                owners.set(declaredField, declaration.name.name);
            }
        }
        for (const declaration of parsed.globalVariables) {
            for (const declaredField of declaration.fields ?? []) {
                owners.set(declaredField, declaration.type?.name ?? declaration.name.name);
            }
        }
        for (const symbol of parsed.symbols.entries) {
            for (const declaredField of symbol.fields ?? []) {
                if (!owners.has(declaredField)) {
                    owners.set(declaredField, symbol.name);
                }
            }
        }
        fieldOwnersByDocument.set(parsed, owners);
    }
    return owners.get(field);
}
function parseDeclaration(source, segmentStart, periodIndex, diagnostics) {
    let contentStart = segmentStart;
    while (contentStart < periodIndex && /\s/u.test(source[contentStart])) {
        contentStart++;
    }
    const derivedArticle = readWord(source, contentStart, periodIndex);
    if (!derivedArticle || !indefiniteArticles.has(derivedArticle.value.toLowerCase())) {
        return undefined;
    }
    const operator = findOperator(source, derivedArticle.end, periodIndex);
    if (!operator) {
        return undefined;
    }
    const derivedNameRange = trimRange(source, derivedArticle.end, operator.start);
    const scalarFactor = operator.value === 'has'
        ? undefined
        : readScalarFactor(source, operator.end, periodIndex);
    let baseNameRange;
    let baseArticleRange;
    let baseType;
    let pointedType;
    let fields;
    if (operator.value === 'has') {
        const parsedFields = parseFields(source, operator.end, periodIndex);
        if (!parsedFields) {
            return undefined;
        }
        baseType = createSyntheticTypeReference('record', {
            start: operator.start,
            end: operator.end
        });
        fields = parsedFields.fields;
        diagnostics.push(...parsedFields.diagnostics);
    }
    else if (scalarFactor) {
        baseNameRange = trimRange(source, scalarFactor.end, periodIndex);
    }
    else {
        const baseArticle = readWord(source, operator.end, periodIndex);
        if (!baseArticle || !indefiniteArticles.has(baseArticle.value.toLowerCase())) {
            return undefined;
        }
        baseArticleRange = {
            start: baseArticle.start,
            end: baseArticle.end
        };
        const pointerTarget = findWord(source, baseArticle.end, periodIndex, 'to');
        const fieldsKeyword = findWord(source, baseArticle.end, pointerTarget?.start ?? periodIndex, 'with');
        baseNameRange = trimRange(source, baseArticle.end, fieldsKeyword?.start ?? pointerTarget?.start ?? periodIndex);
        if (pointerTarget) {
            const pointedArticle = readWord(source, pointerTarget.end, periodIndex);
            if (!pointedArticle || !indefiniteArticles.has(pointedArticle.value.toLowerCase())) {
                return undefined;
            }
            const pointedNameRange = trimRange(source, pointedArticle.end, periodIndex);
            if (pointedNameRange.start === pointedNameRange.end) {
                return undefined;
            }
            pointedType = createTypeReference(source, pointedNameRange);
        }
        if (fieldsKeyword) {
            const parsedFields = parseFields(source, fieldsKeyword.end, periodIndex);
            if (!parsedFields) {
                return undefined;
            }
            fields = parsedFields.fields;
            diagnostics.push(...parsedFields.diagnostics);
        }
    }
    if (derivedNameRange.start === derivedNameRange.end) {
        return undefined;
    }
    const name = createTypeReference(source, derivedNameRange);
    if (!baseType && baseNameRange) {
        if (baseNameRange.start === baseNameRange.end) {
            return undefined;
        }
        baseType = createTypeReference(source, baseNameRange);
    }
    if (!baseType) {
        return undefined;
    }
    const normalizedScalarFactor = scalarFactor?.value
        ?? (isNumberTypeName(baseType.name) ? '1' : undefined);
    if (!name.normalizedName || !baseType.normalizedName || (pointedType && !pointedType.normalizedName)) {
        return undefined;
    }
    return {
        kind: 'type-declaration',
        name,
        articleRange: {
            start: derivedArticle.start,
            end: derivedArticle.end
        },
        baseArticleRange,
        operatorRange: {
            start: operator.start,
            end: operator.end
        },
        baseType,
        pointedType,
        fields,
        scalarFactor: normalizedScalarFactor,
        scalarFactorRange: scalarFactor
            ? { start: scalarFactor.start, end: scalarFactor.end }
            : undefined,
        operator: operator.value,
        range: {
            start: contentStart,
            end: periodIndex + 1
        }
    };
}
function parseFields(source, start, end) {
    const fields = [];
    const diagnostics = [];
    let fieldStart = start;
    while (fieldStart < end) {
        const count = readInteger(source, fieldStart, end);
        if (count) {
            const typeStart = skipWhitespace(source, count.end, end);
            const fieldSeparator = findFieldSeparator(source, typeStart, end);
            const marker = findFieldMarker(source, typeStart, fieldSeparator?.start ?? end);
            const separator = marker
                ? findFieldSeparator(source, marker.end, end)
                : fieldSeparator;
            const typeRange = trimRange(source, typeStart, marker?.start ?? separator?.start ?? end);
            if (typeRange.start === typeRange.end) {
                return undefined;
            }
            const nameRange = marker
                ? trimRange(source, marker.end, separator?.start ?? end)
                : undefined;
            const elementType = createTypeReference(source, typeRange);
            fields.push({
                kind: 'byte-array',
                count: count.value,
                elementType,
                name: nameRange && nameRange.start < nameRange.end
                    ? createTypeReference(source, nameRange)
                    : undefined,
                range: { start: count.start, end: (separator?.start ?? end) }
            });
            if (!['byte', 'bytes'].includes(elementType.normalizedName)) {
                diagnostics.push({
                    message: 'Only contiguous arrays of byte are supported.',
                    range: typeRange
                });
            }
            if (!separator) {
                break;
            }
            fieldStart = separator.nextStart;
            continue;
        }
        const article = readWord(source, fieldStart, end);
        if (!article || !indefiniteArticles.has(article.value.toLowerCase())) {
            return undefined;
        }
        const separator = findFieldSeparator(source, article.end, end);
        const fieldEnd = separator?.start ?? end;
        const marker = findFieldMarker(source, article.end, fieldEnd);
        const explicitName = marker !== undefined;
        const contentStart = explicitName ? marker.end : article.end;
        const referenceMarker = findReferenceMarker(source, contentStart, fieldEnd);
        const contentEnd = referenceMarker?.start ?? fieldEnd;
        const unionMarker = findWord(source, contentStart, contentEnd, 'sob');
        const nameRange = trimRange(source, contentStart, unionMarker?.start ?? contentEnd);
        const typeRange = explicitName
            ? trimRange(source, article.end, marker.start)
            : nameRange;
        if (typeRange.start === typeRange.end || nameRange.start === nameRange.end) {
            return undefined;
        }
        const name = explicitName
            ? createTypeReference(source, nameRange)
            : createExpandedAnotherReference(source, article, nameRange);
        const unionTarget = unionMarker
            ? parseUnionTarget(source, unionMarker.end, contentEnd)
            : undefined;
        if (unionMarker && !unionTarget) {
            return undefined;
        }
        fields.push({
            kind: 'named',
            type: createTypeReference(source, typeRange),
            name,
            range: { start: article.start, end: fieldEnd },
            unionTarget,
            usesTypeAlias: !explicitName,
            isReference: referenceMarker !== undefined
        });
        if (!separator) {
            break;
        }
        fieldStart = separator.nextStart;
    }
    return fields.length > 0 ? { fields, diagnostics } : undefined;
}
function findReferenceMarker(source, start, end) {
    const match = /\(\s*reference\s*\)/iu.exec(source.slice(start, end));
    if (!match) {
        return undefined;
    }
    const matchStart = start + match.index;
    return { start: matchStart, end: matchStart + match[0].length };
}
function skipWhitespace(source, start, end) {
    while (start < end && /\s/u.test(source[start])) {
        start++;
    }
    return start;
}
function parseUnionTarget(source, start, end) {
    const article = readWord(source, start, end);
    if (!article || !new Set(['the']).has(article.value.toLowerCase())) {
        return undefined;
    }
    const targetRange = trimRange(source, article.end, end);
    if (targetRange.start === targetRange.end) {
        return undefined;
    }
    return createTypeReference(source, targetRange);
}
function findFieldMarker(source, start, end) {
    const markers = new Set(['called']);
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        const previousCharacter = match.index > start ? source[match.index - 1] : '';
        const nextCharacter = wordEnd < end ? source[wordEnd] : '';
        if (!isWordCharacter(previousCharacter) &&
            !isWordCharacter(nextCharacter) &&
            markers.has(match[0].toLowerCase())) {
            return { start: match.index, end: wordEnd };
        }
    }
    return undefined;
}
function findAnyWord(source, start, end, expectedWords) {
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        if (!isWordCharacter(match.index > start ? source[match.index - 1] : '') &&
            !isIdentifierJoiner(match.index > start ? source[match.index - 1] : '') &&
            !isWordCharacter(wordEnd < end ? source[wordEnd] : '') &&
            !isIdentifierJoiner(wordEnd < end ? source[wordEnd] : '') &&
            expectedWords.has(match[0].toLowerCase())) {
            return { start: match.index, end: wordEnd, value: match[0] };
        }
    }
    return undefined;
}
function findAnyRoutineParameterArticle(source, start, end) {
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        if (isWordCharacter(match.index > start ? source[match.index - 1] : '') ||
            isIdentifierJoiner(match.index > start ? source[match.index - 1] : '') ||
            isWordCharacter(wordEnd < end ? source[wordEnd] : '') ||
            isIdentifierJoiner(wordEnd < end ? source[wordEnd] : '')) {
            continue;
        }
        const word = match[0].toLowerCase();
        if (indefiniteArticles.has(word)) {
            return { start: match.index, end: wordEnd, value: word };
        }
        const contractedArticle = getContractedRoutineParameterArticle(word);
        if (contractedArticle) {
            return {
                start: match.index,
                end: wordEnd,
                value: contractedArticle.article,
                contractedPreposition: contractedArticle.preposition
            };
        }
    }
    return undefined;
}
function getContractedRoutineParameterArticle(word) {
    const expansion = routineContractions.get(word)?.split(' ');
    if (!expansion ||
        expansion.length !== 2 ||
        !indefiniteArticles.has(expansion[1])) {
        return undefined;
    }
    return { preposition: expansion[0], article: expansion[1] };
}
function findFieldSeparator(source, start, end) {
    const commaIndex = source.indexOf(',', start);
    let separator;
    if (commaIndex !== -1 && commaIndex < end) {
        let nextStart = skipWhitespace(source, commaIndex + 1, end);
        const conjunction = readWord(source, nextStart, end);
        if (conjunction?.value.toLowerCase() === 'and') {
            const afterConjunction = skipWhitespace(source, conjunction.end, end);
            const nextArticle = readWord(source, afterConjunction, end);
            if (nextArticle && indefiniteArticles.has(nextArticle.value.toLowerCase())) {
                nextStart = afterConjunction;
            }
        }
        separator = { start: commaIndex, nextStart };
    }
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        if (!['and', 'or'].includes(match[0].toLowerCase()) ||
            isWordCharacter(match.index > start ? source[match.index - 1] : '') ||
            isWordCharacter(wordEnd < end ? source[wordEnd] : '')) {
            continue;
        }
        if (separator && separator.start < match.index) {
            break;
        }
        const nextStart = skipWhitespace(source, wordEnd, end);
        const nextArticle = readWord(source, nextStart, end);
        const nextCount = readInteger(source, nextStart, end);
        if ((nextArticle && indefiniteArticles.has(nextArticle.value.toLowerCase())) ||
            nextCount) {
            separator = { start: match.index, nextStart };
            break;
        }
    }
    return separator;
}
function readInteger(source, start, end) {
    let numberStart = start;
    while (numberStart < end && /\s/u.test(source[numberStart])) {
        numberStart++;
    }
    const match = /^\d+/u.exec(source.slice(numberStart, end));
    if (!match || !/\s/u.test(source[numberStart + match[0].length] ?? '')) {
        return undefined;
    }
    return {
        value: match[0],
        start: numberStart,
        end: numberStart + match[0].length
    };
}
function readScalarFactor(source, start, end) {
    let numberStart = start;
    while (numberStart < end && /\s/u.test(source[numberStart])) {
        numberStart++;
    }
    const match = /^\d+(?:\/\d+)?/u.exec(source.slice(numberStart, end));
    if (!match || !/\s/u.test(source[numberStart + match[0].length] ?? '')) {
        return undefined;
    }
    const fraction = match[0].split('/');
    if (fraction.length === 2 && BigInt(fraction[1]) === 0n) {
        return undefined;
    }
    return {
        value: match[0],
        start: numberStart,
        end: numberStart + match[0].length
    };
}
function findOperator(source, start, end) {
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        const previousCharacter = match.index > start ? source[match.index - 1] : '';
        const nextCharacter = wordEnd < end ? source[wordEnd] : '';
        if (isWordCharacter(previousCharacter) ||
            isWordCharacter(nextCharacter) ||
            isIdentifierJoiner(previousCharacter) ||
            isIdentifierJoiner(nextCharacter)) {
            continue;
        }
        const normalizedWord = match[0].toLowerCase();
        if (normalizedWord === 'is' ||
            normalizedWord === 'are' ||
            normalizedWord === 'has') {
            return { value: normalizedWord, start: match.index, end: wordEnd };
        }
    }
    return undefined;
}
function findWord(source, start, end, expectedWord) {
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordEnd = match.index + match[0].length;
        const previousCharacter = match.index > start ? source[match.index - 1] : '';
        const nextCharacter = wordEnd < end ? source[wordEnd] : '';
        if (!isWordCharacter(previousCharacter) &&
            !isIdentifierJoiner(previousCharacter) &&
            !isWordCharacter(nextCharacter) &&
            !isIdentifierJoiner(nextCharacter) &&
            match[0].toLowerCase() === expectedWord) {
            return { start: match.index, end: wordEnd };
        }
    }
    return undefined;
}
function findWordOutsideStrings(source, start, end, expectedWord) {
    const quotedRanges = findQuotedRanges(source, { start, end });
    let quotedRangeIndex = 0;
    const words = /\p{L}+/gu;
    words.lastIndex = start;
    let match;
    while ((match = words.exec(source)) && match.index < end) {
        const wordStart = match.index;
        while (quotedRangeIndex < quotedRanges.length &&
            quotedRanges[quotedRangeIndex].end <= wordStart) {
            quotedRangeIndex++;
        }
        const quotedRange = quotedRanges[quotedRangeIndex];
        if (quotedRange && wordStart >= quotedRange.start && wordStart < quotedRange.end) {
            words.lastIndex = quotedRange.end;
            continue;
        }
        const wordEnd = match.index + match[0].length;
        if (!isWordCharacter(match.index > start ? source[match.index - 1] : '') &&
            !isWordCharacter(wordEnd < end ? source[wordEnd] : '') &&
            match[0].toLowerCase() === expectedWord) {
            return { start: match.index, end: wordEnd };
        }
    }
    return undefined;
}
const emptyQuotedRanges = [];
function findQuotedRanges(source, range) {
    let quotedRanges;
    let index = range.start;
    while (index < range.end) {
        const quoteStart = source.indexOf('"', index);
        if (quoteStart === -1 || quoteStart >= range.end) {
            break;
        }
        index = quoteStart + 1;
        while (index < range.end) {
            if (source[index] !== '"') {
                index++;
                continue;
            }
            if (source[index + 1] === '"') {
                index += 2;
                continue;
            }
            index++;
            break;
        }
        quotedRanges ??= [];
        quotedRanges.push({ start: quoteStart, end: index });
    }
    return quotedRanges ?? emptyQuotedRanges;
}
function readWord(source, start, end) {
    let wordStart = start;
    while (wordStart < end && /\s/u.test(source[wordStart])) {
        wordStart++;
    }
    const match = /^[\p{L}\p{N}_]+/u.exec(source.slice(wordStart, end));
    if (!match) {
        return undefined;
    }
    return {
        value: match[0],
        start: wordStart,
        end: wordStart + match[0].length
    };
}
function isWordCharacter(character) {
    return /[\p{L}\p{N}_]/u.test(character);
}
function trimRange(source, start, end) {
    while (start < end && /\s/u.test(source[start])) {
        start++;
    }
    while (end > start && /\s/u.test(source[end - 1])) {
        end--;
    }
    return { start, end };
}
function createTypeReference(source, range) {
    const name = source.slice(range.start, range.end).replace(/\s+/gu, ' ');
    return {
        name,
        normalizedName: normalizeTypeName(name),
        range
    };
}
function createExpandedAnotherReference(source, article, range) {
    const reference = createTypeReference(source, range);
    if (article.value.toLowerCase() !== 'another') {
        return reference;
    }
    const name = `other ${reference.name}`;
    return {
        name,
        normalizedName: normalizeTypeName(name),
        range: { start: article.start, end: range.end }
    };
}
//# sourceMappingURL=typeParser.js.map