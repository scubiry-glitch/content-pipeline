-- 公开信笺由模型同步产出脱敏宋画构图描述（一笺一景），与正文同版入库，供单卡配画优先使用。
ALTER TABLE cl_moments
  ADD COLUMN IF NOT EXISTS art_scene text;
