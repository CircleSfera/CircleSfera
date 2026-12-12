import 'reflect-metadata';
import { runCli } from './cli/commands.js';
import { helpdeskDatabaseUrl } from './prisma/prisma.module.js';
import { PrismaService } from './prisma/prisma.service.js';

// The operator's commands (npm run organization:create / agent:invite), run
// against the Help Desk database. Everything they do is in cli/commands.ts,
// with its tests; this only connects and reports the exit code.
const prisma = new PrismaService(helpdeskDatabaseUrl());
try {
  process.exitCode = await runCli(process.argv.slice(2), prisma, {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
} finally {
  await prisma.$disconnect();
}
