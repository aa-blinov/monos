import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { attachmentText, noteEmbeddings, noteIndex, notes, sentReminders } from '../schema.js';
import { stripNotesPrefix } from '../../vault/path.js';
import { hydrateNoteFromIndexRow } from '../../vault/indexer.js';
import { assertNow, escapeLike, mapNote, safeJsonParse } from './helpers.js';

function hydrateJoinedRow(r) {
  return hydrateNoteFromIndexRow(
    {
      tags_json: r.tagsJson,
      props_json: r.propsJson,
      links_json: r.linksJson,
      attachment_refs_json: r.attachmentRefsJson,
      locked: r.locked,
      date: r.date,
      due: r.due,
      todo: r.todo,
      todo_completed: r.todoCompleted,
      tasks_open: r.tasksOpen,
      tasks_done: r.tasksDone,
      source_url: r.sourceUrl,
      title: r.title,
      category: r.category,
      pinned: r.pinned,
      favorite: r.favorite,
      excerpt: r.excerpt,
    },
    {
      id: r.id,
      vaultId: r.vaultId,
      path: r.path,
      currentVersion: r.currentVersion,
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
      color: r.color ?? null,
      lastOpened: r.lastOpened === null || r.lastOpened === undefined ? null : Number(r.lastOpened),
    },
  );
}

function buildIndexedFilterClauses({ vaultId, folder = '', direct = false, tag = '', favorite = false }) {
  const clauses = [eq(notes.vaultId, vaultId)];
  if (favorite) clauses.push(eq(noteIndex.favorite, true));
  const cleanFolder = stripNotesPrefix(folder).replace(/\/+$/, '');
  if (direct) {
    if (!cleanFolder) {
      clauses.push(sql`${notes.path} NOT LIKE '%/%'`);
    } else {
      const escapedPrefix = `${escapeLike(cleanFolder)}/`;
      clauses.push(sql`${notes.path} LIKE ${`${escapedPrefix}%`} ESCAPE '\\'`);
      clauses.push(sql`${notes.path} NOT LIKE ${`${escapedPrefix}%/%`} ESCAPE '\\'`);
    }
  } else if (cleanFolder) {
    const escapedPrefix = `${escapeLike(cleanFolder)}/`;
    clauses.push(sql`${notes.path} LIKE ${`${escapedPrefix}%`} ESCAPE '\\'`);
  }
  if (tag) {
    const needle = String(tag);
    clauses.push(sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${noteIndex.tagsJson}::jsonb) AS t(val) WHERE lower(t.val) = lower(${needle}))`);
  }
  return clauses;
}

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
          title: noteIndex.title,
          category: noteIndex.category,
          tagsJson: noteIndex.tagsJson,
          propsJson: noteIndex.propsJson,
          pinned: noteIndex.pinned,
          favorite: noteIndex.favorite,
          locked: noteIndex.locked,
          date: noteIndex.date,
          due: noteIndex.due,
          todo: noteIndex.todo,
          todoCompleted: noteIndex.todoCompleted,
          tasksOpen: noteIndex.tasksOpen,
          tasksDone: noteIndex.tasksDone,
          sourceUrl: noteIndex.sourceUrl,
          excerpt: noteIndex.excerpt,
          linksJson: noteIndex.linksJson,
          attachmentRefsJson: noteIndex.attachmentRefsJson,
        })
        .from(notes)
        .innerJoin(noteIndex, eq(noteIndex.noteId, notes.id))
        .where(eq(notes.vaultId, vaultId));
      return rows.map(hydrateJoinedRow);
    },

    async queryIndexedNotes({ vaultId, folder = '', direct = false, tag = '', favorite = false, sort = 'recent', limit = 36, offset = 0 }) {
      const whereClause = and(...buildIndexedFilterClauses({ vaultId, folder, direct, tag, favorite }));
      const orderBy = sort === 'title' || sort === 'name'
        ? [asc(sql`lower(${noteIndex.title})`), asc(notes.id)]
        : sort === 'opened'
          ? [desc(sql`COALESCE(${notes.lastOpened}, 0)`), desc(notes.updatedAt), asc(notes.id)]
          : sort === 'created'
            ? [desc(notes.createdAt), asc(notes.id)]
            : [desc(notes.updatedAt), asc(notes.id)];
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
          title: noteIndex.title,
          category: noteIndex.category,
          tagsJson: noteIndex.tagsJson,
          pinned: noteIndex.pinned,
          favorite: noteIndex.favorite,
          locked: noteIndex.locked,
          due: noteIndex.due,
          todo: noteIndex.todo,
          todoCompleted: noteIndex.todoCompleted,
          tasksOpen: noteIndex.tasksOpen,
          tasksDone: noteIndex.tasksDone,
          excerpt: noteIndex.excerpt,
          totalCount: sql`count(*) OVER()::int`,
        })
        .from(notes)
        .innerJoin(noteIndex, eq(noteIndex.noteId, notes.id))
        .where(whereClause)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset);
      let total = rows.length > 0 ? Number(rows[0].totalCount ?? 0) : 0;
      if (rows.length === 0 && offset > 0) {
        const [countRow] = await db
          .select({ cnt: sql`count(*)::int` })
          .from(notes)
          .innerJoin(noteIndex, eq(noteIndex.noteId, notes.id))
          .where(whereClause);
        total = Number(countRow?.cnt ?? 0);
      }
      return {
        notes: rows.map((r) => hydrateJoinedRow({ ...r, propsJson: '[]', linksJson: '[]', attachmentRefsJson: '[]', date: null, sourceUrl: null })),
        total,
      };
    },

    async listTaskCandidateNotes({ vaultId }) {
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
        .innerJoin(noteIndex, eq(noteIndex.noteId, notes.id))
        .where(and(
          eq(noteIndex.vaultId, vaultId),
          eq(noteIndex.locked, false),
          or(
            isNotNull(noteIndex.due),
            eq(noteIndex.todo, true),
            sql`${noteIndex.tasksOpen} > 0`,
            sql`${noteIndex.tasksDone} > 0`,
          ),
        ));
      return rows.map((r) => ({
        ...mapNote(r),
        color: r.color ?? null,
        lastOpened: r.lastOpened === null || r.lastOpened === undefined ? null : Number(r.lastOpened),
      }));
    },

    async listDueNotesForReminders({ vaultId }) {
      const rows = await db
        .select({
          id: notes.id,
          path: notes.path,
          title: noteIndex.title,
          due: noteIndex.due,
        })
        .from(noteIndex)
        .innerJoin(notes, eq(notes.id, noteIndex.noteId))
        .leftJoin(
          sentReminders,
          and(
            eq(sentReminders.vaultId, noteIndex.vaultId),
            eq(sentReminders.noteId, noteIndex.noteId),
            eq(sentReminders.dueValue, noteIndex.due),
          ),
        )
        .where(and(
          eq(noteIndex.vaultId, vaultId),
          eq(noteIndex.locked, false),
          eq(noteIndex.todoCompleted, false),
          isNotNull(noteIndex.due),
          isNull(sentReminders.noteId),
        ));
      return rows;
    },

    async getTagStatsAggregated({ vaultId }) {
      const result = await db.execute(sql`
        SELECT t.tag AS tag, count(DISTINCT ni.note_id)::int AS count
        FROM note_index ni
        CROSS JOIN LATERAL jsonb_array_elements_text(ni.tags_json::jsonb) AS t(tag)
        WHERE ni.vault_id = ${vaultId}
          AND ni.locked = false
          AND ni.tags_json <> '[]'
          AND ni.tags_json <> ''
          AND t.tag <> ''
        GROUP BY t.tag
        ORDER BY count DESC, lower(t.tag) ASC, t.tag ASC
      `);
      const rows = Array.isArray(result) ? result : (result?.rows || []);
      return rows.map((r) => ({ tag: String(r.tag), count: Number(r.count ?? 0) }));
    },

    async hasAnyCustomProperties({ vaultId }) {
      const [row] = await db
        .select({ noteId: noteIndex.noteId })
        .from(noteIndex)
        .where(and(
          eq(noteIndex.vaultId, vaultId),
          eq(noteIndex.locked, false),
          sql`${noteIndex.propsJson} <> '[]'`,
          sql`${noteIndex.propsJson} <> ''`,
        ))
        .limit(1);
      return Boolean(row);
    },

    async listLinkingCandidateNotes({ vaultId }) {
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
          linksJson: noteIndex.linksJson,
        })
        .from(notes)
        .innerJoin(noteIndex, eq(noteIndex.noteId, notes.id))
        .where(and(
          eq(noteIndex.vaultId, vaultId),
          eq(noteIndex.locked, false),
          sql`${noteIndex.linksJson} <> '[]'`,
          sql`${noteIndex.linksJson} <> ''`,
        ));
      return rows.map((r) => ({
        ...mapNote(r),
        color: r.color ?? null,
        lastOpened: r.lastOpened === null || r.lastOpened === undefined ? null : Number(r.lastOpened),
        links: safeJsonParse(r.linksJson, []),
      }));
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

    async upsertNoteEmbedding({ vaultId, noteId, indexedVersion, model = 'local-v1', dims = 128, vectorJson, now }) {
      assertNow(now);
      await db
        .insert(noteEmbeddings)
        .values({
          noteId,
          vaultId,
          indexedVersion: String(indexedVersion || ''),
          model: String(model || 'local-v1'),
          dims: Number(dims || 128),
          vectorJson: String(vectorJson || '[]'),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: noteEmbeddings.noteId,
          set: {
            vaultId,
            indexedVersion: String(indexedVersion || ''),
            model: String(model || 'local-v1'),
            dims: Number(dims || 128),
            vectorJson: String(vectorJson || '[]'),
            updatedAt: now,
          },
        });
    },

    async deleteNoteEmbedding({ vaultId, noteId }) {
      await db
        .delete(noteEmbeddings)
        .where(and(eq(noteEmbeddings.vaultId, vaultId), eq(noteEmbeddings.noteId, noteId)));
    },

    async listNoteEmbeddings({ vaultId }) {
      const rows = await db
        .select()
        .from(noteEmbeddings)
        .where(eq(noteEmbeddings.vaultId, vaultId));
      return rows.map((r) => ({
        noteId: r.noteId,
        vaultId: r.vaultId,
        indexedVersion: r.indexedVersion,
        model: r.model,
        dims: Number(r.dims || 128),
        vector: safeJsonParse(r.vectorJson, []),
        updatedAt: Number(r.updatedAt),
      }));
    },
  };
}
