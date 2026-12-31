import { Inject, Injectable } from '@nestjs/common';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetBeforeDesc,
} from '../common/pagination/keyset.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { userNotFound } from './admin-account-record.service.js';
import {
  STAFF_LIST_PAGE_DEFAULT,
  STAFF_LIST_PAGE_MAX,
} from './dto/staff-list-page.dto.js';

// What a staff note shows: who wrote it, or null once that staff identity
// is deleted.
const STAFF_NOTE_SELECT = {
  id: true,
  body: true,
  createdAt: true,
  author: { select: { displayName: true } },
} as const;

function toStaffNote(note: {
  id: string;
  body: string;
  createdAt: Date;
  author: { displayName: string } | null;
}) {
  return {
    id: note.id,
    body: note.body,
    createdAt: note.createdAt,
    author: note.author?.displayName ?? null,
  };
}

// The notes staff keep on an account.
@Injectable()
export class AdminStaffNotesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // The notes the staff left on an account, newest first.
  async getStaffNotes(userId: string) {
    const notes = await this.prisma.staffNote.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: STAFF_NOTE_SELECT,
    });
    return notes.map(toStaffNote);
  }

  // One page of the notes, newest first. The cursor names the last note of
  // the page before (its createdAt and id), so the next page starts strictly
  // after it however many notes there are; a malformed cursor starts from
  // the top. nextCursor is null on the last page.
  async getStaffNotesPage(
    userId: string,
    cursor?: string,
    limit: number = STAFF_LIST_PAGE_DEFAULT,
  ) {
    const take = Math.min(Math.max(limit, 1), STAFF_LIST_PAGE_MAX);
    const after = cursor ? decodeKeysetCursor(cursor) : null;
    const rows = await this.prisma.staffNote.findMany({
      where: { userId, ...(after && keysetBeforeDesc(after)) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      select: STAFF_NOTE_SELECT,
    });
    const items = rows.slice(0, take);
    const last = items.at(-1);
    return {
      items: items.map(toStaffNote),
      nextCursor:
        rows.length > take && last
          ? encodeKeysetCursor({ createdAt: last.createdAt, id: last.id })
          : null,
    };
  }

  // A note is added, never edited or deleted. It changes nothing in the
  // account and is never shown to its holder.
  async addStaffNote(adminId: string, userId: string, body: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw userNotFound();
    const note = await this.prisma.staffNote.create({
      data: { userId, authorId: adminId, body },
      select: {
        id: true,
        body: true,
        createdAt: true,
        author: { select: { displayName: true } },
      },
    });
    return {
      id: note.id,
      body: note.body,
      createdAt: note.createdAt,
      author: note.author?.displayName ?? null,
    };
  }
}
