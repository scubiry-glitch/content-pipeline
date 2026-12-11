-- 054 · 事实的来源（G6.2 逐字稿 + 纪要互补）
-- origin = 'summary'：纪要补充的事实，不是会上发言；quote 存纪要原文、anchor_turns 为空。
-- 其余节点表（决议 / 假设 / 问题 / 风险）用 metadata.origin，承诺用 evidence_refs 里的 source，不需要改表。
ALTER TABLE mn_claims ADD COLUMN IF NOT EXISTS origin text;
