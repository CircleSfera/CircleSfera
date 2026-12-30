import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEMBER_FILE_ACCESS } from './member-files.js';

// Areas that stay the owner's: direct messages, money, the
// owner's notices, the account, the company's verification and its
// advertising campaigns. No route there may be opened to a team member until
// a later step reviews it.
const OWNER_ONLY_DIRS = [
  'chat',
  'payments',
  'notifications',
  'users',
  'admin',
  'push',
  'company-verification',
  'ad-campaigns',
];

const SRC = join(import.meta.dirname, '..');

function controllers(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllers(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

describe('routes open to team members', () => {
  it('none in the areas that stay with the owner', () => {
    const opened = OWNER_ONLY_DIRS.flatMap((dir) =>
      controllers(join(SRC, dir)).filter((file) =>
        readFileSync(file, 'utf8').includes('@MemberAllowed('),
      ),
    );
    expect(opened).toEqual([]);
  });

  it('the owner areas exist, so the check above looks somewhere', () => {
    for (const dir of OWNER_ONLY_DIRS) {
      expect(controllers(join(SRC, dir)).length, dir).toBeGreaterThan(0);
    }
  });

  // Every file passes through these two, whatever it is of, so they are open
  // as reading is and the file's own rules (MediaAuthService) decide with the
  // role: MEMBER_FILE_ACCESS says which areas are closed, those of the
  // owner's directories above among them.
  it('of the stored files, the check of a file and the grants to read one: each file is decided for the role', () => {
    const source = readFileSync(
      join(SRC, 'media', 'media.controller.ts'),
      'utf8',
    );
    const routes = source.match(/^ {2}@(?:Get|Post|Patch|Delete|Put)\(.*$/gm);
    expect(routes).toEqual(["  @Get('auth-check')", "  @Post('grants')"]);
    expect(source.match(/@MemberAllowed\([^)]*\)/g)).toEqual([
      "@MemberAllowed('browse')",
      "@MemberAllowed('browse')",
    ]);
    // The role reaches the rules in both: from the session, and from who
    // uses the grant now.
    expect(source).toContain('req.user?.memberRole');
    expect(source).toContain('viewer.memberRole');
    // What belongs to the owner's directories stays closed as a file too.
    expect(MEMBER_FILE_ACCESS.messages).toBeNull();
  });

  it('in the creator tools, only figures open: promotions, revenue and its export stay with the owner', () => {
    const source = readFileSync(
      join(SRC, 'creator', 'creator.controller.ts'),
      'utf8',
    );
    // Each route block from one decorator line to the next method.
    const blocks = source.split(/\n(?= {2}@(?:Get|Post|Patch|Delete|Put)\()/);
    const opened = blocks
      .filter((b) => b.includes('@MemberAllowed('))
      .map((b) => b.match(/@(?:Get|Post|Patch|Delete|Put)\('([^']*)'\)/)?.[1]);
    expect(opened.sort()).toEqual(
      [
        'activity-chart',
        'analytics/retention',
        'analytics/top-posts',
        'posts',
        'stats',
        'stories',
      ].sort(),
    );
    for (const block of blocks.filter((b) => b.includes('@MemberAllowed('))) {
      expect(block).toContain("@MemberAllowed('analytics.read')");
    }
  });
});
