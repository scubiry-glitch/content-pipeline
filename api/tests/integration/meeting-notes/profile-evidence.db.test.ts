import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { observeIdentitySource } from '../../../src/modules/meeting-notes/review/observeIdentitySource.js';
import { confirmMeetingParticipantBinding, listMeetingParticipantReview } from '../../../src/modules/meeting-notes/review/meetingParticipantIdentity.js';
import { evidenceDirectory, loadProfileEvidence } from '../../../src/modules/meeting-notes/review/profileEvidenceStore.js';

it('复用本场确认的出处，同名候选并列；重试、换稿、改绑和跨工作区读取', async () => {
  const db = await getClient();
  const ws = randomUUID(), other = randomUUID(), first = randomUUID(), second = randomUUID(), outside = randomUUID();
  try {
    await db.query('BEGIN');
    await db.query(`CREATE TEMP TABLE assets (id text PRIMARY KEY, workspace_id uuid, title text, content text, metadata jsonb DEFAULT '{}');
      CREATE TEMP TABLE mn_people (id uuid PRIMARY KEY, canonical_name text, workspace_id uuid, aliases text[] DEFAULT '{}', role text, org text, metadata jsonb DEFAULT '{}');
      CREATE TEMP TABLE mn_meeting_participants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), meeting_id text, raw_label text,
        normalized_label text, label_kind text, role text, occurrences int DEFAULT 1, status text DEFAULT 'pending',
        confirmed_person_id uuid, confirmed_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        metadata jsonb DEFAULT '{}', UNIQUE(meeting_id,normalized_label));
      CREATE TEMP TABLE mn_unresolved_mentions (id uuid, meeting_id text, normalized_name text, status text)`);
    const original = '青禾 00:15\n开会。';
    await db.query(`INSERT INTO assets(id,workspace_id,title,content) VALUES ('original',$1,'原稿',$3),('next',$1,'下一场',$3),('foreign',$2,'外部',$3);
    `, [ws, other, original]);
    await db.query(`INSERT INTO mn_people(id,canonical_name,workspace_id) VALUES ($1,'许澜',$3),($2,'青禾',$3),($4,'青禾',$5)`,
      [first,second,ws,outside,other]);
    const review = (id: string, workspace = ws) => listMeetingParticipantReview({db}, id, workspace);
    for (const m of ['original','original','next']) await observeIdentitySource(db, ws, m, original);
    const [p] = await review('original');
    expect(p.canLearnAlias).toBe(true);
    const confirm = (id: string, learnAlias: boolean) => confirmMeetingParticipantBinding({db}, 'original', p.participantId,
      id, ws, { learnAlias, sourceVersion: p.sourceVersion! });
    await confirm(first, true);
    await confirm(first, true);
    const [suggestion] = await review('next');
    expect(suggestion.status).toBe('pending');
    expect(suggestion.candidates.map(c => c.person.id)).toEqual([first, second]);
    expect(suggestion.candidates[0].sources[0].excerpts).toEqual([{line: 1, text: '青禾 00:15'}]);
    const profile = (await loadProfileEvidence(db, ws, await evidenceDirectory(db, ws, first), true)).get(first)!;
    expect(profile.facts).toHaveLength(1);
    expect(profile.attendance).toHaveLength(1);
    const shared = '说话人1 00:15\n大家好，我叫许澜。';
    await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES ('room',$1,'共享稿',$2)", [ws,shared]);
    await observeIdentitySource(db,ws,'room',shared);
    const [track] = await review('room');
    for (let i=0;i<2;i++) await confirmMeetingParticipantBinding({db},'room',track.participantId,first,ws,
      { attendanceOnly:true, sourceVersion:track.sourceVersion! });
    expect((await review('room')).map(x => [x.rawLabel,x.status]).sort()).toEqual([['许澜','confirmed'],['说话人1','pending']]);
    expect(await review('original', other)).toEqual([]);
    await expect(confirm(outside,true)).rejects.toMatchObject({code:'PERSON_NOT_IN_MEETING_WORKSPACE'});
    await db.query("UPDATE assets SET content = '新版' WHERE id = 'original'");
    expect((await review('next'))[0].candidates.map(c => c.person.id)).toEqual([second]);
    await expect(confirm(first,true)).rejects.toMatchObject({code:'SOURCE_CHANGED'});
    await db.query("UPDATE assets SET content=$1 WHERE id='original'", [original]);
    await confirm(second, false);
    expect((await review('next'))[0].candidates.map(c => c.person.id)).toEqual([second]);
    expect((await review('original'))[0].confirmedPerson?.id).toBe(second);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
