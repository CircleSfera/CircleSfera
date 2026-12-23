#!/usr/bin/env node

/**
 * CircleSfera database query check
 *
 * Compares the Prisma calls of the package it is started in with the types of
 * its generated client, and fails on a field, or a value of a closed list,
 * that does not exist. The compiler alone lets some through: a query whose
 * `where` or `select` is built apart, spread or typed loosely may name a
 * field the schema does not have, and the database client refuses it only
 * when it runs. It also fails on a part of a query whose type does not say
 * what it names, since nothing can tell whether that part is right.
 *
 * Not seen: a call through an interface written by hand in place of the
 * client's own types, or an operation taken off its model first; raw SQL; a
 * field added against the type of a query (`Object.assign`, a cast where it
 * is assigned); an object cast into the place of a plain value; and whether a
 * text only known when it runs is a value of a closed list.
 *
 * It reads the types with the classic edition of the TypeScript compiler
 * (`@circlesfera/typescript-classic`, another name for `typescript` 6): the
 * one the project builds with has no interface for scripts.
 *
 * Usage, from a package directory, with its Prisma client generated:
 *   node ../scripts/check-database-queries.mjs
 */

import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from '@circlesfera/typescript-classic';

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
const VALUE_TYPES = new Set(['Date', 'Decimal', 'Buffer', 'Uint8Array']);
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

// The cast given to an empty `{}` or `[]`, which is filled later: only the
// cast may say with what.
function castOfEmpty(expression) {
  if (ts.isParenthesizedExpression(expression)) {
    return castOfEmpty(expression.expression);
  }
  if (
    !ts.isAsExpression(expression) ||
    ts.isConstTypeReference(expression.type)
  ) {
    return undefined;
  }
  const inside = bare(expression);
  const isEmpty =
    (ts.isObjectLiteralExpression(inside) && inside.properties.length === 0) ||
    (ts.isArrayLiteralExpression(inside) && inside.elements.length === 0);
  return isEmpty ? expression : undefined;
}

// Whether an expression says by itself which fields it names, whatever comes
// after it. A cast hides them, and an empty list is filled later.
function isWritten(expression) {
  if (ts.isParenthesizedExpression(expression)) {
    return isWritten(expression.expression);
  }
  if (ts.isAsExpression(expression)) {
    return ts.isConstTypeReference(expression.type)
      ? isWritten(expression.expression)
      : false;
  }
  if (ts.isSatisfiesExpression(expression)) {
    return isWritten(expression.expression);
  }
  if (ts.isConditionalExpression(expression)) {
    return isWritten(expression.whenTrue) && isWritten(expression.whenFalse);
  }
  return (
    ts.isObjectLiteralExpression(expression) ||
    (ts.isArrayLiteralExpression(expression) && expression.elements.length > 0)
  );
}

// What a class gives its instances, and what it keeps private, is not copied
// with their fields.
const isOfClass = (property) =>
  property.declarations?.some(
    (declaration) =>
      ts.isClassLike(declaration.parent) &&
      (ts.isMethodDeclaration(declaration) ||
        ts.isAccessor(declaration) ||
        (declaration.name && ts.isPrivateIdentifier(declaration.name))),
  ) ?? false;

/**
 * Checks the Prisma calls of the files of a program. `unread` are the parts
 * of a query whose type does not say which fields they name.
 */
export function checkQueries(program, isChecked) {
  const checker = program.getTypeChecker();
  const problems = new Set();
  const unread = new Set();
  let calls = 0;

  const itemsOf = (type) =>
    type.flags & OBJECT
      ? checker.getIndexTypeOfType(type, ts.IndexKind.Number)
      : undefined;
  const isRecord = (type) => (type.flags & OBJECT) !== 0 && !itemsOf(type);

  const isValue = (type) => VALUE_TYPES.has(type.symbol?.name);
  const takesAnyName = (type) =>
    checker.getIndexTypeOfType(type, ts.IndexKind.String) !== undefined;

  function note(list, node, trail) {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    list.add(`${file.fileName}:${line + 1} ${trail}`);
  }

  // Whether a type comes from a library or from the generated client, whose
  // types name what they may. One made here with a helper of the language
  // (Record, Partial, Pick) does not.
  const isForeign = (type) => {
    const one = itemsOf(type) ?? type;
    const declarations = one.symbol?.declarations ?? [];
    return (
      declarations.length > 0 &&
      !(
        one.objectFlags & ts.ObjectFlags.Mapped &&
        declarations.every((declaration) =>
          program.isSourceFileDefaultLibrary(declaration.getSourceFile()),
        )
      ) &&
      declarations.every(
        (declaration) => declaration.getSourceFile().isDeclarationFile,
      )
    );
  };

  // Whether a type says nothing of the fields a value has: `any`, `object`,
  // `{}` or a record of any name. The type of a literal `{}` says it has none.
  const isOpaque = (type) =>
    (type.flags &
      (LOOSE | ts.TypeFlags.Instantiable | ts.TypeFlags.NonPrimitive)) !==
      0 ||
    (isRecord(type) &&
      (takesAnyName(type) ||
        (type.getProperties().length === 0 &&
          !((type.symbol?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral))));

  // Compares a text with the ones taken in its place, when they are listed.
  function compareText(text, types, node, trail) {
    const listed = types.filter((type) => type.isStringLiteral());
    if (
      listed.length > 0 &&
      !types.some((type) => type.flags & ts.TypeFlags.String) &&
      !listed.some((type) => type.value === text)
    ) {
      note(problems, node, `${trail} = '${text}'`);
    }
  }

  // Compares what is known of a value written elsewhere: its type.
  function compareType(type, expected, node, trail, within = new Set()) {
    const types = expected.flatMap(membersOf);
    const records = recordsOf(types);
    for (const written of membersOf(type)) {
      if (within.has(written)) continue;
      const inside = new Set(within).add(written);
      // A type parameter is what it extends.
      const member =
        written.flags & ts.TypeFlags.Instantiable
          ? (checker.getBaseConstraintOfType(written) ?? written)
          : written;
      if (member !== written) {
        compareType(member, types, node, trail, inside);
        continue;
      }
      if (member.isStringLiteral()) {
        compareText(member.value, types, node, trail);
        continue;
      }
      const items = checker.isArrayLikeType(member) && itemsOf(member);
      if (items) {
        const each = types.map(itemsOf).filter(Boolean);
        compareType(items, each, node, `${trail}[]`, inside);
        continue;
      }
      if (!records || isValue(member)) continue;
      if (isOpaque(member)) {
        note(unread, node, trail);
        continue;
      }
      if (!isRecord(member)) continue;
      for (const property of member.getProperties()) {
        if (isOfClass(property)) continue;
        const name = `${trail}.${property.name}`;
        const known = fieldOf(records, property.name, node);
        if (!known) {
          note(problems, node, name);
          continue;
        }
        const own = checker.getTypeOfSymbolAtLocation(property, node);
        for (const one of membersOf(own)) {
          if (!isForeign(one)) compareType(one, known, node, name, inside);
        }
      }
    }
  }

  // The types among them with fields to compare with; undefined when there
  // is none, or when one takes any name (JSON).
  function recordsOf(types) {
    const records = types.filter(isRecord);
    return records.length > 0 && !records.some(takesAnyName)
      ? records
      : undefined;
  }

  // The types a field has in them, or undefined when none has it.
  function fieldOf(records, name, node) {
    const found = records.map((type) => type.getProperty(name)).filter(Boolean);
    return found.length > 0
      ? found.map((symbol) => checker.getTypeOfSymbolAtLocation(symbol, node))
      : undefined;
  }

  // The fields a constant was given where it is declared, when they are
  // written there: more is known of them than its type says.
  function initialValueOf(symbol) {
    const declaration = symbol?.valueDeclaration;
    return declaration &&
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(declaration.name) &&
      !declaration.type &&
      declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer &&
      isWritten(declaration.initializer)
      ? declaration.initializer
      : undefined;
  }

  // The names a property may have: several when it is computed, none when
  // they cannot be told.
  function namesOf(property) {
    if (!ts.isComputedPropertyName(property.name)) return [property.name.text];
    const types = membersOf(
      checker.getTypeAtLocation(property.name.expression),
    );
    return types.every((type) => type.isStringLiteral())
      ? types.map((type) => type.value)
      : [];
  }

  // The cast that says a value of unknown type is a plain one: a text or a
  // number names no fields.
  function castToValue(expression) {
    const plain =
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BigIntLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.Null |
      ts.TypeFlags.Undefined;
    return ts.isAsExpression(expression) &&
      checker.getTypeAtLocation(bare(expression)).flags & LOOSE &&
      membersOf(checker.getTypeAtLocation(expression)).every(
        (type) => type.flags & plain,
      )
      ? expression
      : undefined;
  }

  // Compares an expression with the types Prisma takes in its place.
  function compare(written, expected, trail) {
    const cast = castOfEmpty(written) ?? castToValue(written);
    if (cast) {
      compareType(checker.getTypeAtLocation(cast), expected, cast, trail);
      return;
    }
    const expression = bare(written);
    if (ts.isConditionalExpression(expression)) {
      compare(expression.whenTrue, expected, trail);
      compare(expression.whenFalse, expected, trail);
      return;
    }
    if (ts.isBinaryExpression(expression)) {
      // `a && b` gives b; `a || b` and `a ?? b` may give either.
      const operator = expression.operatorToken.kind;
      const { left, right } = expression;
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
        compare(right, expected, trail);
        return;
      }
      if (operator === ts.SyntaxKind.QuestionQuestionToken) {
        compare(left, expected, trail);
        compare(right, expected, trail);
        return;
      }
      if (operator === ts.SyntaxKind.BarBarToken) {
        // An empty text on the left gives way to what is on the right.
        for (const type of membersOf(checker.getTypeAtLocation(left))) {
          if (type.isStringLiteral() && type.value === '') continue;
          compareType(type, expected, left, trail);
        }
        compare(right, expected, trail);
        return;
      }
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
    if (ts.isIdentifier(expression)) {
      const value = initialValueOf(checker.getSymbolAtLocation(expression));
      if (value) {
        compare(value, types, trail);
        return;
      }
    }
    if (!ts.isObjectLiteralExpression(expression)) {
      const type = checker.getTypeAtLocation(expression);
      compareType(type, types, expression, trail);
      return;
    }
    const records = recordsOf(types);
    if (!records) return;
    for (const property of expression.properties) {
      if (ts.isSpreadAssignment(property)) {
        compare(property.expression, types, trail);
        continue;
      }
      const names = namesOf(property);
      if (names.length === 0) note(unread, property, trail);
      for (const name of names) {
        const known = fieldOf(records, name, property);
        if (!known) {
          note(problems, property, `${trail}.${name}`);
        } else if (ts.isPropertyAssignment(property)) {
          compare(property.initializer, known, `${trail}.${name}`);
        } else if (ts.isShorthandPropertyAssignment(property)) {
          compareShorthand(property, known, `${trail}.${name}`);
        }
      }
    }
  }

  // Compares `{ where }`, whose value is the variable of that name.
  function compareShorthand(property, expected, trail) {
    const symbol = checker.getShorthandAssignmentValueSymbol(property);
    const value = initialValueOf(symbol);
    if (value) {
      compare(value, expected, trail);
    } else {
      const type = checker.getTypeAtLocation(property.name);
      compareType(type, expected, property, trail);
    }
  }

  // What a Prisma operation takes; nothing for any other function.
  function argumentsOf(callee) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(callee));
    return membersOf(type)
      .flatMap((member) => member.getCallSignatures())
      .map((signature) => signature.typeParameters?.[0])
      .map(
        (parameter) => parameter && checker.getBaseConstraintOfType(parameter),
      )
      .filter((args) => args && /Args\b/.test(checker.typeToString(args)));
  }

  // The name of the operation a call makes, however it is written.
  function operationOf(callee) {
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
    return ts.isElementAccessExpression(callee) &&
      ts.isStringLiteralLike(callee.argumentExpression)
      ? callee.argumentExpression.text
      : undefined;
  }

  function visit(node) {
    const name = ts.isCallExpression(node) && operationOf(node.expression);
    if (name && OPERATIONS.has(name) && node.arguments[0]) {
      const types = argumentsOf(node.expression);
      if (types.length > 0) {
        calls += 1;
        const args = checker.typeToString(types[0]).split('<')[0];
        compare(node.arguments[0], types, args);
      } else if (checker.getTypeAtLocation(node.expression).flags & LOOSE) {
        note(unread, node, `the client of ${name}`);
      }
    }
    ts.forEachChild(node, visit);
  }

  for (const file of program.getSourceFiles()) {
    if (!file.isDeclarationFile && isChecked(file.fileName)) visit(file);
  }
  return { calls, unread: [...unread], problems: [...problems] };
}

// Beside the code that is built: the scripts, checked with their own options.
const CONFIGS = ['tsconfig.json', 'tsconfig.scripts.json'];

/** The files and options of a package, from its tsconfig files. */
export function configOf(directory) {
  const files = new Set();
  let options = {};
  for (const name of CONFIGS) {
    const path = resolve(directory, name);
    if (!ts.sys.fileExists(path)) continue;
    const config = ts.getParsedCommandLineOfConfigFile(path, undefined, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(problem) {
        throw new Error(
          ts.flattenDiagnosticMessageText(problem.messageText, '\n'),
        );
      },
    });
    for (const file of config.fileNames) files.add(file);
    options = { ...options, ...config.options };
  }
  return { fileNames: [...files], options: { ...options, noEmit: true } };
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
  const report = (title, parts) => {
    if (parts.length === 0) return;
    console.error(title);
    for (const part of parts) console.error(`  ${relative(directory, part)}`);
  };
  report('Queries that name what the schema does not have:', problems);
  report(
    'Parts of a query whose type does not say what they name (any, unknown, Record<string, …>). Give them, or the client, their own type:',
    unread,
  );
  if (problems.length + unread.length > 0) process.exit(1);
  console.log(`✔ ${calls} database queries name only what the schema has.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
