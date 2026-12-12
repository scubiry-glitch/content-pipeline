-- 归档导入资产 ID 去掉 archive_ 前缀（存量数据修复，幂等）。
--
-- 背景（2026-12-12）：12-08 的归档导入用 'archive_' + randomUUID() 作为资产 ID。
-- 但会议分析契约要求资产 ID 是纯 UUID：mn_runs.scope_id / mn_commitments.meeting_id
-- 等 mn_* 列都是 uuid 类型，staged 全链路按 assets.id（文本）定位会议。带前缀的
-- 会议资产永远无法入队分析（scope 被静默置空），公共事务线 12-11 之后的 3 篇会议
-- 因此漏跑。归档出处由 metadata.archive 完整承载，ID 前缀冗余。
-- 代码已改为 newArchiveAssetId()（纯 UUID），本迁移把存量 archive_<uuid> 改写为 <uuid>。
--
-- 关键点：14 个外键指向 assets.id 且不可延迟。为了让"父表+子表同一事务内改写"
-- 成立，把外键设为 DEFERRABLE INITIALLY IMMEDIATE（默认行为不变，仅显式
-- SET CONSTRAINTS ALL DEFERRED 时延迟到提交校验），再在迁移事务内统一改写。
-- 幂等：没有 LIKE 'archive|_%' 的行时全部为空操作，可重复执行。
--
-- 改写前已全库预检：uuid 部分与既有资产零撞车；受影响行已备份到
-- /tmp/cp-mig-backup/assets-archive-ids.csv（1789 行）。

-- 1) 外键改为可延迟（INITIALLY IMMEDIATE：正常运行时行为不变）
ALTER TABLE ai_task_recommendations        ALTER CONSTRAINT ai_task_recommendations_source_asset_id_fkey           DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE asset_ai_analysis              ALTER CONSTRAINT asset_ai_analysis_asset_id_fkey                        DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE asset_content_chunks           ALTER CONSTRAINT asset_content_chunks_asset_id_fkey                     DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE asset_embeddings               ALTER CONSTRAINT asset_embeddings_asset_id_fkey                         DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE asset_deep_analysis            ALTER CONSTRAINT asset_deep_analysis_asset_id_fkey                      DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE mn_consensus_items             ALTER CONSTRAINT mn_consensus_items_meeting_id_fkey                     DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE mn_focus_map                   ALTER CONSTRAINT mn_focus_map_meeting_id_fkey                           DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE mn_tensions                    ALTER CONSTRAINT mn_tensions_meeting_id_fkey                            DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE content_document_candidates    ALTER CONSTRAINT content_document_candidates_workspace_id_asset_id_fkey DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE content_registry_taxonomy_sources ALTER CONSTRAINT content_registry_taxonomy_sources_workspace_id_asset_id_fkey DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE content_taxonomy_nodes         ALTER CONSTRAINT content_taxonomy_nodes_workspace_id_source_asset_id_fkey DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE content_document_facets        ALTER CONSTRAINT content_document_facets_workspace_id_asset_id_fkey     DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE content_archive_imports        ALTER CONSTRAINT content_archive_imports_workspace_id_asset_id_fkey     DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE content_document_capabilities  ALTER CONSTRAINT content_document_capabilities_workspace_id_asset_id_fkey DEFERRABLE INITIALLY IMMEDIATE;

-- 2) 本事务内延迟全部外键校验，父表与子表统一改写
SET CONSTRAINTS ALL DEFERRED;

UPDATE assets                             SET id = substring(id from 9)            WHERE id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_archive_imports            SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_document_candidates        SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_document_facets            SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_facts                      SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_party_links                SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_document_capabilities      SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_registry_taxonomy_sources  SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE content_taxonomy_nodes             SET source_asset_id = substring(source_asset_id from 9) WHERE source_asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE ai_task_recommendations            SET source_asset_id = substring(source_asset_id from 9) WHERE source_asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE asset_content_chunks               SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE asset_quotes                       SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE asset_embeddings                   SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE asset_deep_analysis                SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE asset_ai_analysis                  SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE asset_tracked_files                SET asset_id = substring(asset_id from 9) WHERE asset_id LIKE 'archive|_%' ESCAPE '|';
UPDATE mn_consensus_items                 SET meeting_id = substring(meeting_id from 9) WHERE meeting_id LIKE 'archive|_%' ESCAPE '|';
UPDATE mn_focus_map                       SET meeting_id = substring(meeting_id from 9) WHERE meeting_id LIKE 'archive|_%' ESCAPE '|';
UPDATE mn_tensions                        SET meeting_id = substring(meeting_id from 9) WHERE meeting_id LIKE 'archive|_%' ESCAPE '|';

-- 3) 兜底断言：不应再有 archive_ 前缀资产，且 uuid 改写后无孤儿引用
DO $$
DECLARE
  leftover_assets int;
  orphan_refs int;
BEGIN
  SELECT count(*) INTO leftover_assets FROM assets WHERE id LIKE 'archive|_%' ESCAPE '|';
  IF leftover_assets > 0 THEN
    RAISE EXCEPTION '仍有 % 行 archive_ 前缀资产未改写', leftover_assets;
  END IF;
  SELECT count(*) INTO orphan_refs FROM content_document_candidates c
    WHERE c.asset_id IS NOT NULL
      AND (c.asset_id LIKE 'archive|_%' ESCAPE '|'
           OR NOT EXISTS (SELECT 1 FROM assets a WHERE a.id = c.asset_id));
  IF orphan_refs > 0 THEN
    RAISE EXCEPTION 'candidates 有 % 行孤儿/未改写引用', orphan_refs;
  END IF;
END
$$;
