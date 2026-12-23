#!/usr/bin/env node

/**
 * CircleSfera database query check
 *
 * Compares every Prisma call of the package it is started in with the types of
 * its generated client, and fails on a field that does not exist. The
 * compiler alone lets some through: a query whose `where` or `select` is
 * built apart, spread or typed loosely may name a field the schema does not
 * have, and the database client refuses it only when it runs.
 *
 * It reads the types with the classic edition of the TypeScript compiler
 * (`typescript-classic`): the one the project builds with has no interface
 * for scripts.
 *
 * Usage, from a package directory, with its Prisma client generated:
 *   node ../scripts/check-database-queries.mjs
 */

import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript-classic';

const OPERATIONS = new Set([
  'aggregate',
  'count',
  'create',
  'createMany',
  'createManyAndReturn',
  'delete',
  'deleteMany',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
]);

// Values, whose own properties are not fields of a query.
const VALUE_TYPE = /\b(?:Date|Decimal|Buffer|Uint8Array)\b/;
const OBJECT = ts.TypeFlags.Object | ts.TypeFlags.Intersection;
const LOOSE = ts.TypeFlags.Any | ts.TypeFlags.Unknown;

// Every type a value may have, one by one.
const membersOf = (type) =>
  type.isUnion() ? type.types.flatMap(membersOf) : [type];

// The expression inside parentheses and type annotations.
function bare(expression) {
  return ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
    ? bare(expression.expression)
    : expression;
}

/**
 * Checks the Prisma calls of the files of a program. `unread` counts the
 * parts of a query typed as `any`, which say nothing of their fields.
 */
export function checkQueries(program, isChecked) {
  const checker = program.getTypeChecker();
  const problems = new Set();
  let calls = 0;
  let unread = 0;

  const itemsOf = (type) =>
    checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  const isRecord = (type) => (type.flags & OBJECT) !== 0 && !itemsOf(type);

  function report(node, trail) {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    problems.add(`${file.fileName}:${line + 1} ${trail}`);
  }

  // Whether a type is written in the code checked, and not in a library or in
  // the generated client, whose types name what they may.
  const isOwn = (type) =>
    type.symbol?.declarations?.some(
      (declaration) => !declaration.getSourceFile().isDeclarationFile,
    ) ?? false;

  // Compares what is known of a value written elsewhere: its type.
  function compareType(type, expected, node, trail, within = new Set()) {
    if (type.flags & LOOSE) {
      unread += 1;
      return;
    }
    const types = expected.flatMap(membersOf);
    for (const member of membersOf(type)) {
      if (within.has(member)) continue;
      const inside = new Set(within).add(member);
      const items = checker.isArrayLikeType(member) && itemsOf(member);
      if (items) {
        const each = types.map(itemsOf).filter(Boolean);
        compareType(items, each, node, `${trail}[]`, inside);
        continue;
      }
      const records = recordsOf(types);
      if (
        !records ||
        !isRecord(member) ||
        VALUE_TYPE.test(checker.typeToString(member))
      ) {
        continue;
      }
      for (const property of member.getProperties()) {
        const known = fieldOf(records, property.name, node);
        if (!known) {
          report(node, `${trail}.${property.name}`);
          continue;
        }
        const own = checker.getTypeOfSymbolAtLocation(property, node);
        if (membersOf(own).some((one) => isOwn(itemsOf(one) ?? one))) {
          compareType(own, known, node, `${trail}.${property.name}`, inside);
        }
      }
    }
  }

  // The types among them with fields to compare with; undefined when there
  // is none, or when one takes any name (JSON).
  function recordsOf(types) {
    const records = types.filter(isRecord);
    const anyName = records.some((type) =>
      checker.getIndexTypeOfType(type, ts.IndexKind.String),
    );
    return records.length > 0 && !anyName ? records : undefined;
  }

  // The types a field has in them, or undefined when none has it.
  function fieldOf(records, name, node) {
    const found = records.map((type) => type.getProperty(name)).filter(Boolean);
    return found.length > 0
      ? found.map((symbol) => checker.getTypeOfSymbolAtLocation(symbol, node))
      : undefined;
  }

  // Compares an expression with the types Prisma takes in its place.
  function compare(written, expected, trail) {
    const expression = bare(written);
    if (ts.isConditionalExpression(expression)) {
      compare(expression.whenTrue, expected, trail);
      compare(expression.whenFalse, expected, trail);
      return;
    }
    if (ts.isBinaryExpression(expression)) {
      // `a && b` gives b; `a || b` and `a ?? b` may give either.
      if (
        expression.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        compare(expression.left, expected, trail);
      }
      compare(expression.right, expected, trail);
      return;
    }
    const types = expected.flatMap(membersOf);
    if (ts.isArrayLiteralExpression(expression)) {
      const items = types.map(itemsOf).filter(Boolean);
      for (const item of expression.elements) {
        // Spread, another array; a set or any other list has no fields.
        if (!ts.isSpreadElement(item)) {
          compare(item, items, `${trail}[]`);
        } else if (
          membersOf(checker.getTypeAtLocation(item.expression)).every(itemsOf)
        ) {
          compare(item.expression, types, trail);
        }
      }
      return;
    }
    if (!ts.isObjectLiteralExpression(expression)) {
      compareType(
        checker.getTypeAtLocation(expression),
        types,
        expression,
        trail,
      );
      return;
    }
    const records = recordsOf(types);
    if (!records) return;
    for (const property of expression.properties) {
      if (ts.isSpreadAssignment(property)) {
        compare(property.expression, types, trail);
        continue;
      }
      if (!property.name || ts.isComputedPropertyName(property.name)) continue;
      const name = property.name.text;
      const known = fieldOf(records, name, property);
      if (!known) {
        report(property, `${trail}.${name}`);
      } else if (ts.isPropertyAssignment(property)) {
        compare(property.initializer, known, `${trail}.${name}`);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        compareType(
          checker.getTypeOfSymbolAtLocation(
            checker.getShorthandAssignmentValueSymbol(property),
            property,
          ),
          known,
          property,
          `${trail}.${name}`,
        );
      }
    }
  }

  // What a Prisma operation takes, or undefined for any other function.
  function argumentsOf(callee) {
    for (const signature of checker
      .getTypeAtLocation(callee)
      .getCallSignatures()) {
      const parameter = signature.typeParameters?.[0];
      const type = parameter && checker.getBaseConstraintOfType(parameter);
      if (type && /Args\b/.test(checker.typeToString(type))) return type;
    }
    return undefined;
  }

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      OPERATIONS.has(node.expression.name.text) &&
      node.arguments[0]
    ) {
      const type = argumentsOf(node.expression);
      if (type) {
        calls += 1;
        const name = checker.typeToString(type).split('<')[0];
        compare(node.arguments[0], [type], name);
      }
    }
    ts.forEachChild(node, visit);
  }

  for (const file of program.getSourceFiles()) {
    if (!file.isDeclarationFile && isChecked(file.fileName)) visit(file);
  }
  return { calls, unread, problems: [...problems] };
}

/** The files and options of a package, from its tsconfig.json. */
export function configOf(directory) {
  const path = resolve(directory, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  const { fileNames, options } = ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    directory,
  );
  return { fileNames, options: { ...options, noEmit: true } };
}

function main() {
  const directory = process.cwd();
  const { fileNames, options } = configOf(directory);
  // The unit tests call a stand-in, not the database.
  const files = fileNames.filter((file) => !file.endsWith('.spec.ts'));
  const { calls, unread, problems } = checkQueries(
    ts.createProgram(files, options),
    (file) => !file.includes('/node_modules/') && !file.endsWith('.spec.ts'),
  );

  // Without the generated client no call has the types of a query, and the
  // check would pass having checked nothing.
  if (calls === 0) {
    console.error(
      'No database query was recognised. Is the Prisma client generated? (npx prisma generate)',
    );
    process.exit(1);
  }
  if (problems.length > 0) {
    console.error('Queries that name a field the schema does not have:');
    for (const problem of problems) {
      console.error(`  ${relative(directory, problem)}`);
    }
    process.exit(1);
  }
  console.log(
    `✔ ${calls} database queries name only fields of the schema (${unread} parts typed as any were not read).`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
