-- 火山北京的会议分析 worker（cloud-worker-14）加入派单心跳（migration 042）。
-- 2026-12-14 用户决定会议原文可显式派到 cloud-worker-14；不在心跳表里会被判离线、转走。
-- Idempotent；只放宽 worker 取值，不动 RLS。
ALTER TABLE dispatch_workers DROP CONSTRAINT IF EXISTS dispatch_workers_worker_check;
ALTER TABLE dispatch_workers ADD CONSTRAINT dispatch_workers_worker_check
  CHECK (worker IN ('volcano-beijing', 'laptop-worker', 'local-mac', 'cloud-worker-14'));
