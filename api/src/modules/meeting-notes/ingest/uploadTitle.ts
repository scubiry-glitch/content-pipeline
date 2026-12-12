/**
 * 从上传文件名派生资产标题。
 *
 * 飞书「会议档案」导出的文件常带 16 位文档 ID 前缀（如
 * `2f22c1d03e2de6f3-20260701_银联青雁卡宠物卡交流会_原始转写.md`），
 * 该前缀无业务含义，直接入标题只会造成「标题乱」。
 * 规则：仅当开头是 16 位十六进制字符紧跟连字符时剥离；其余一律原样保留。
 */
export function deriveUploadTitle(filename: string): string {
  const trimmed = filename.trim();
  const stripped = trimmed.replace(/^[0-9a-f]{16}-(?=\S)/i, '');
  return stripped.length > 0 ? stripped : trimmed;
}
