import { randomUUID } from 'node:crypto';

/**
 * An in-memory stand-in for the Help Desk database, for the tests of the
 * sign-in: the delegates and the query shapes the code uses (equality, null,
 * lt/lte/gt/gte/in, OR, compound unique keys, increment, include of a to-one
 * relation), unique keys enforced, and a transaction that rolls back when
 * its function throws. The unit tests run without a database, as CI runs
 * them; the schema itself is checked against its migrations by
 * `prisma:check-migrations`.
 */

type Row = Record<string, any>;
type Where = Record<string, any>;

export type ModelName =
  | 'helpdeskOrganization'
  | 'helpdeskAgent'
  | 'helpdeskAgentSession'
  | 'helpdeskSignInChallenge'
  | 'helpdeskRecoveryCode'
  | 'helpdeskAgentInvitation'
  | 'helpdeskAgentAuthEvent'
  | 'helpdeskHostNotice';

interface ModelSpec {
  defaults: Row;
  unique: string[][];
  relations: Record<string, { model: ModelName; key: string }>;
}

const MODELS: Record<ModelName, ModelSpec> = {
  helpdeskOrganization: {
    defaults: {
      locales: [],
      timeZone: 'Europe/Madrid',
      hostBaseUrl: null,
      hostSigningSecret: null,
      hostSigningSecretsPrevious: [],
      hostSigningSecretPreviousUntil: null,
    },
    unique: [['slug']],
    relations: {},
  },
  helpdeskAgent: {
    defaults: {
      role: 'AGENT',
      passwordHash: null,
      totpSecret: null,
      totpEnabledAt: null,
      totpLastTimeStep: null,
      failedSignIns: 0,
      lockedUntil: null,
      disabledAt: null,
      hostRef: null,
    },
    unique: [['organizationId', 'email']],
    relations: {
      organization: { model: 'helpdeskOrganization', key: 'organizationId' },
    },
  },
  helpdeskAgentSession: {
    defaults: { revokedAt: null },
    unique: [['tokenHash']],
    relations: { agent: { model: 'helpdeskAgent', key: 'agentId' } },
  },
  helpdeskSignInChallenge: {
    defaults: { totpSecret: null, attempts: 0, usedAt: null },
    unique: [['tokenHash']],
    relations: { agent: { model: 'helpdeskAgent', key: 'agentId' } },
  },
  helpdeskRecoveryCode: {
    defaults: { usedAt: null },
    unique: [['agentId', 'codeHash']],
    relations: {},
  },
  helpdeskAgentInvitation: {
    defaults: { usedAt: null },
    unique: [['tokenHash']],
    relations: { agent: { model: 'helpdeskAgent', key: 'agentId' } },
  },
  helpdeskAgentAuthEvent: {
    defaults: { agentId: null },
    unique: [],
    relations: {},
  },
  helpdeskHostNotice: {
    defaults: {
      status: 'PENDING',
      attempts: 0,
      deliveredAt: null,
      lastFailure: null,
    },
    unique: [],
    relations: {
      organization: { model: 'helpdeskOrganization', key: 'organizationId' },
    },
  },
};

/** A query as Prisma.sql builds it. */
interface RawQuery {
  sql: string;
  values: unknown[];
}

function isRawQuery(value: unknown): value is RawQuery {
  return isPlainObject(value) && typeof value.sql === 'string';
}

const OPERATORS = new Set(['lt', 'lte', 'gt', 'gte', 'in', 'not']);

function comparable(value: unknown): unknown {
  return value instanceof Date ? value.getTime() : value;
}

function isPlainObject(value: unknown): value is Row {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function matchesOperators(value: unknown, condition: Row): boolean {
  const v = comparable(value) as any;
  return Object.entries(condition).every(([op, operand]) => {
    const o = comparable(operand) as any;
    switch (op) {
      case 'lt':
        return v !== null && v !== undefined && v < o;
      case 'lte':
        return v !== null && v !== undefined && v <= o;
      case 'gt':
        return v !== null && v !== undefined && v > o;
      case 'gte':
        return v !== null && v !== undefined && v >= o;
      case 'in':
        return (operand as unknown[]).map(comparable).includes(v);
      default:
        return !matchesValue(value, operand);
    }
  });
}

function matchesValue(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (isPlainObject(condition)) {
    return matchesOperators(value, condition);
  }
  return comparable(value) === comparable(condition);
}

export function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'OR') {
      return (condition as Where[]).some((part) => matches(row, part));
    }
    if (key === 'AND') {
      return (condition as Where[]).every((part) => matches(row, part));
    }
    // A compound unique key, such as organizationId_email: { ... }.
    if (
      isPlainObject(condition) &&
      !Object.keys(condition).some((k) => OPERATORS.has(k))
    ) {
      return matches(row, condition);
    }
    return matchesValue(row[key], condition);
  });
}

function applyData(row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (isPlainObject(value) && 'increment' in value) {
      row[key] = (row[key] as number) + (value.increment as number);
    } else if (isPlainObject(value) && 'decrement' in value) {
      row[key] = (row[key] as number) - (value.decrement as number);
    } else {
      row[key] = value;
    }
  }
  row.updatedAt = new Date();
}

export class UniqueConstraintError extends Error {
  code = 'P2002';
}

export class FakePrisma {
  tables: Record<ModelName, Row[]> = Object.fromEntries(
    Object.keys(MODELS).map((name) => [name, []]),
  ) as unknown as Record<ModelName, Row[]>;

  readonly helpdeskOrganization = this.delegate('helpdeskOrganization');
  readonly helpdeskAgent = this.delegate('helpdeskAgent');
  readonly helpdeskAgentSession = this.delegate('helpdeskAgentSession');
  readonly helpdeskSignInChallenge = this.delegate('helpdeskSignInChallenge');
  readonly helpdeskRecoveryCode = this.delegate('helpdeskRecoveryCode');
  readonly helpdeskAgentInvitation = this.delegate('helpdeskAgentInvitation');
  readonly helpdeskAgentAuthEvent = this.delegate('helpdeskAgentAuthEvent');
  readonly helpdeskHostNotice = this.delegate('helpdeskHostNotice');
  /** The raw queries sent, as Prisma.sql built them. */
  readonly rawQueries: RawQuery[] = [];

  async $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.tables);
    try {
      return await fn(this);
    } catch (error) {
      for (const name of Object.keys(snapshot) as ModelName[]) {
        this.tables[name] = snapshot[name];
      }
      throw error;
    }
  }

  /**
   * The health check's SELECT 1, and the outbox's two statements, each in
   * one step as the single statement is. Both join each notice to its
   * organization, for its slug, and return copies of the rows as the
   * statement left them, so a later write does not change what was returned:
   *
   * - giving up (it sets "status" to FAILED; values: the most attempts, the
   *   kind for a notice out of attempts that kept none, the kind for a
   *   notice too old, the time now, the oldest time of making kept, the most
   *   attempts): the due PENDING notices made at or before that time, or
   *   with the most attempts or more, become FAILED with an empty payload;
   *   their failure kind is, for those with the most attempts or more, the
   *   one they kept or else the kind for none, and for the others the kind
   *   for a notice too old. Returns the contract, the slug and the kind;
   * - the claim (it sets "attempts"; values: the lease, the time now, the
   *   oldest time of making kept, the most attempts, the limit): the due
   *   PENDING notices made after that time with fewer than the most
   *   attempts, earliest due first, up to the limit, each with one more
   *   attempt and held until the lease. Returns what the attempt needs.
   */
  async $queryRaw(query?: unknown): Promise<unknown[]> {
    if (!isRawQuery(query)) return [{ '?column?': 1 }];
    this.rawQueries.push(query);
    const slugOf = (row: Row): string | undefined =>
      this.tables.helpdeskOrganization.find(
        (organization) => organization.id === row.organizationId,
      )?.slug;
    const due = (now: Date) =>
      this.tables.helpdeskHostNotice.filter(
        (row) =>
          row.status === 'PENDING' &&
          row.nextAttemptAt.getTime() <= now.getTime() &&
          slugOf(row) !== undefined,
      );
    if (query.sql.includes(`SET "status" = 'FAILED'`)) {
      const [maxAttempts, outOfAttempts, expired, now, oldest] =
        query.values as [number, string, string, Date, Date, number];
      const givenUp = due(now).filter(
        (row) =>
          row.createdAt.getTime() <= oldest.getTime() ||
          row.attempts >= maxAttempts,
      );
      for (const row of givenUp) {
        Object.assign(row, {
          status: 'FAILED',
          payload: {},
          lastFailure:
            row.attempts >= maxAttempts
              ? (row.lastFailure ?? outOfAttempts)
              : expired,
        });
      }
      return givenUp.map((row) => ({
        contract: row.contract,
        organization: slugOf(row),
        failure: row.lastFailure,
      }));
    }
    if (query.sql.includes('SET "attempts"')) {
      const [leaseUntil, now, oldest, maxAttempts, limit] = query.values as [
        Date,
        Date,
        Date,
        number,
        number,
      ];
      const taken = due(now)
        .filter(
          (row) =>
            row.createdAt.getTime() > oldest.getTime() &&
            row.attempts < maxAttempts,
        )
        .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
        .slice(0, limit);
      for (const row of taken) {
        row.attempts += 1;
        row.nextAttemptAt = new Date(leaseUntil);
      }
      return taken.map((row) =>
        structuredClone({
          id: row.id,
          organizationId: row.organizationId,
          organization: slugOf(row),
          contract: row.contract,
          payload: row.payload,
          attempts: row.attempts,
          createdAt: row.createdAt,
        }),
      );
    }
    throw new Error(`The fake does not run this statement: ${query.sql}`);
  }

  async $connect(): Promise<void> {}
  async $disconnect(): Promise<void> {}

  /** The rows of a model, for a test to read or change directly. */
  rows(model: ModelName): Row[] {
    return this.tables[model];
  }

  private withRelations(model: ModelName, row: Row, include?: Row): Row {
    const copy = structuredClone(row);
    if (!include) return copy;
    const spec: ModelSpec = MODELS[model];
    for (const [name, nested] of Object.entries(include)) {
      const relation = spec.relations[name];
      const target = this.tables[relation.model].find(
        (candidate) => candidate.id === row[relation.key],
      );
      copy[name] =
        target === undefined
          ? null
          : this.withRelations(
              relation.model,
              target,
              isPlainObject(nested) ? nested.include : undefined,
            );
    }
    return copy;
  }

  private checkUnique(model: ModelName, row: Row): void {
    const spec: ModelSpec = MODELS[model];
    for (const fields of spec.unique) {
      const clash = this.tables[model].some(
        (other) =>
          other !== row &&
          fields.every(
            (field) => comparable(other[field]) === comparable(row[field]),
          ),
      );
      if (clash) {
        throw new UniqueConstraintError(
          `Unique constraint failed on ${model}(${fields.join(', ')})`,
        );
      }
    }
  }

  private delegate(model: ModelName) {
    const table = () => this.tables[model];
    const find = (where: Where) => table().find((row) => matches(row, where));
    const insert = (data: Row) => {
      const now = new Date();
      const row: Row = {
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        ...(model === 'helpdeskAgentSession' ? { lastSeenAt: now } : {}),
        ...(model === 'helpdeskHostNotice' ? { nextAttemptAt: now } : {}),
        ...structuredClone(MODELS[model].defaults),
      };
      applyData(row, data);
      if (data.updatedAt === undefined) row.updatedAt = row.createdAt;
      this.checkUnique(model, row);
      table().push(row);
      return row;
    };
    return {
      findUnique: async (args: { where: Where; include?: Row }) => {
        const row = find(args.where);
        return row ? this.withRelations(model, row, args.include) : null;
      },
      findUniqueOrThrow: async (args: { where: Where; include?: Row }) => {
        const row = find(args.where);
        if (!row) throw new Error(`No ${model} found`);
        return this.withRelations(model, row, args.include);
      },
      findFirst: async (args: { where?: Where; include?: Row } = {}) => {
        const row = find(args.where ?? {});
        return row ? this.withRelations(model, row, args.include) : null;
      },
      findMany: async (args: { where?: Where; include?: Row } = {}) =>
        table()
          .filter((row) => matches(row, args.where))
          .map((row) => this.withRelations(model, row, args.include)),
      count: async (args: { where?: Where } = {}) =>
        table().filter((row) => matches(row, args.where)).length,
      create: async (args: { data: Row }) => structuredClone(insert(args.data)),
      createMany: async (args: { data: Row[] }) => {
        for (const data of args.data) insert(data);
        return { count: args.data.length };
      },
      update: async (args: { where: Where; data: Row }) => {
        const row = find(args.where);
        if (!row) throw new Error(`No ${model} found to update`);
        applyData(row, args.data);
        this.checkUnique(model, row);
        return structuredClone(row);
      },
      updateMany: async (args: { where?: Where; data: Row }) => {
        const rows = table().filter((row) => matches(row, args.where));
        for (const row of rows) applyData(row, args.data);
        return { count: rows.length };
      },
      // One statement, as UPDATE ... RETURNING: nothing runs between the
      // check of the where and the write.
      updateManyAndReturn: async (args: { where?: Where; data: Row }) => {
        const rows = table().filter((row) => matches(row, args.where));
        for (const row of rows) applyData(row, args.data);
        return rows.map((row) => structuredClone(row));
      },
      deleteMany: async (args: { where?: Where } = {}) => {
        const keep = table().filter((row) => !matches(row, args.where));
        const count = table().length - keep.length;
        this.tables[model] = keep;
        return { count };
      },
    };
  }
}
