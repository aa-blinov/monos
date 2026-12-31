import { and, eq, ne, or, sql } from 'drizzle-orm';
import { attachmentText, noteIndex, notes } from '../schema.js';
import { hydrateNoteFromIndexRow } from '../../vault/indexer.js';
import { assertNow, escapeLike, mapNote } from './helpers.js';

export function createVaultIndexRepository(db) {
  return {
    async upsertNoteIndex({ vaultId, entry }) {
      const payload = {
        noteId: entry.noteId,
        vaultId,
        path: entry.path,
        title: entry.title,
        category: entry.category,
        tagsJson: JSON.stringify(entry.tags || []),
        propsJson: JSON.stringify(entry.props || []),
        pinned: Boolean(entry.pinned),
        favorite: Boolean(entry.favorite),
        locked: Boolean(entry.locked),
        date: entry.date ?? null,
        due: entry.due ?? null,
        todo: Boolean(entry.todo),
        todoCompleted: Boolean(entry.todoCompleted),
        tasksOpen: Number(entry.tasksOpen ?? 0),
        tasksDone: Number(entry.tasksDone ?? 0),
        sourceUrl: entry.sourceUrl ?? null,
        excerpt: entry.excerpt || '',
        linksJson: JSON.stringify(entry.links || []),
        attachmentRefsJson: JSON.stringify(entry.attachmentRefs || []),
        indexedVersion: entry.indexedVersion,
        ftsTitle: entry.ftsTitle || '',
        ftsTags: entry.ftsTags || '',
        bodyText: entry.ftsBody || '',
      };
      await db
        .insert(noteIndex)
        .values(payload)
        .onConflictDoUpdate({
          target: noteIndex.noteId,
          set: {
            vaultId: payload.vaultId,
            path: payload.path,
            title: payload.title,
            category: payload.category,
            tagsJson: payload.tagsJson,
            propsJson: payload.propsJson,
            pinned: payload.pinned,
            favorite: payload.favorite,
            locked: payload.locked,
            date: payload.date,
            due: payload.due,
            todo: payload.todo,
            todoCompleted: payload.todoCompleted,
            tasksOpen: payload.tasksOpen,
            tasksDone: payload.tasksDone,
            sourceUrl: payload.sourceUrl,
            excerpt: payload.excerpt,
            linksJson: payload.linksJson,
            attachmentRefsJson: payload.attachmentRefsJson,
            indexedVersion: payload.indexedVersion,
            ftsTitle: payload.ftsTitle,
            ftsTags: payload.ftsTags,
            bodyText: payload.bodyText,
          },
        });
    },

    async listStaleNotes({ vaultId }) {
      const rows = await db
        .select({
          id: notes.id,
          vaultId: notes.vaultId,
          path: notes.path,
          currentVersion: notes.currentVersion,
          createdAt: notes.createdAt,
          updatedAt: notes.updatedAt,
          color: notes.color,
          lastOpened: notes.lastOpened,
        })
        .from(notes)
        .leftJoin(noteIndex, eq(noteIndex.noteId, notes.id))
        .where(and(
          eq(notes.vaultId, vaultId),
          or(
            sql`${noteIndex.noteId} IS NULL`,
            ne(noteIndex.indexedVersion, notes.currentVersion),
            ne(noteIndex.path, notes.path),
          ),
        ));
      return rows.map((row) => ({
        ...mapNote(row),
        color: row.color ?? null,
        lastOpened: row.lastOpened === null || row.lastOpened === undefined ? null : Number(row.lastOpened),
      }));
    },

    async pruneOrphanIndexEntries({ vaultId }) {
      await db.execute(sql`
        DELETE FROM note_index i
        WHERE i.vault_id = ${vaultId}
          AND NOT EXISTS (
            SELECT 1 FROM notes n WHERE n.id = i.note_id AND n.vault_id = i.vault_id
          )
      `);
    },

    async listIndexedNotes({ vaultId }) {
      const [indexRows, noteRows] = await Promise.all([
        db.select().from(noteIndex).where(eq(noteIndex.vaultId, vaultId)),
        db.select().from(notes).where(eq(notes.vaultId, vaultId)),
      ]);
      const byNoteId = new Map(indexRows.map((r) => [r.noteId, r]));
      const out = [];
      for (const n of noteRows) {
        const idx = byNoteId.get(n.id);
        if (!idx) continue;
        out.push(hydrateNoteFromIndexRow(
          {
            tags_json: idx.tagsJson,
            props_json: idx.propsJson,
            links_json: idx.linksJson,
            attachment_refs_json: idx.attachmentRefsJson,
            locked: idx.locked,
            date: idx.date,
            due: idx.due,
            todo: idx.todo,
            todo_completed: idx.todoCompleted,
            tasks_open: idx.tasksOpen,
            tasks_done: idx.tasksDone,
            source_url: idx.sourceUrl,
            title: idx.title,
            category: idx.category,
            pinned: idx.pinned,
            favorite: idx.favorite,
            excerpt: idx.excerpt,
          },
          {
            ...mapNote(n),
            color: n.color ?? null,
            lastOpened: n.lastOpened === null || n.lastOpened === undefined ? null : Number(n.lastOpened),
          },
        ));
      }
      return out;
    },

    async searchFtsNoteIds({ vaultId, terms }) {
      if (!Array.isArray(terms) || terms.length === 0) return null;
      const cleanTerms = terms.filter((t) => typeof t === 'string' && t.length > 0);
      if (cleanTerms.length === 0) return null;
      const clauses = cleanTerms.map((term) => {
        const pattern = `%${escapeLike(term)}%`;
        return sql`(${noteIndex.path} || ' ' || ${noteIndex.ftsTitle} || ' ' || ${noteIndex.ftsTags} || ' ' || ${noteIndex.bodyText}) ILIKE ${pattern} ESCAPE '\\'`;
      });
      const rows = await db
        .select({ noteId: noteIndex.noteId })
        .from(noteIndex)
        .where(and(eq(noteIndex.vaultId, vaultId), ...clauses));
      return rows.map((r) => r.noteId);
    },

    async upsertAttachmentText({ vaultId, blobId, text, status, now }) {
      assertNow(now);
      await db
        .insert(attachmentText)
        .values({
          vaultId,
          blobId,
          extractedText: String(text || ''),
          status: String(status || 'ok'),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [attachmentText.vaultId, attachmentText.blobId],
          set: {
            extractedText: String(text || ''),
            status: String(status || 'ok'),
            updatedAt: now,
          },
        });
    },

    async getAttachmentText({ vaultId, blobId }) {
      const [row] = await db
        .select()
        .from(attachmentText)
        .where(and(eq(attachmentText.vaultId, vaultId), eq(attachmentText.blobId, blobId)))
        .limit(1);
      return row ? { text: row.extractedText, status: row.status, updatedAt: Number(row.updatedAt) } : null;
    },

    async searchAttachmentFts({ vaultId, terms }) {
      if (!Array.isArray(terms) || terms.length === 0) return [];
      const cleanTerms = terms.filter((t) => typeof t === 'string' && t.length > 0);
      if (cleanTerms.length === 0) return [];
      const clauses = cleanTerms.map((term) => {
        const pattern = `%${escapeLike(term)}%`;
        return sql`${attachmentText.extractedText} ILIKE ${pattern} ESCAPE '\\'`;
      });
      const rows = await db
        .select({ blobId: attachmentText.blobId, text: attachmentText.extractedText })
        .from(attachmentText)
        .where(and(eq(attachmentText.vaultId, vaultId), ...clauses));
      return rows;
    },

    async listAttachmentTextStats(vaultId) {
      const [row] = await db
        .select({ cnt: sql`count(*)::int` })
        .from(attachmentText)
        .where(and(eq(attachmentText.vaultId, vaultId), eq(attachmentText.status, 'ok')));
      return { indexedCount: Number(row?.cnt ?? 0) };
    },
  };
}
