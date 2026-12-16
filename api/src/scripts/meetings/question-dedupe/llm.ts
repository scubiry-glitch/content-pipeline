/** 从模型输出里抠出 JSON 对象（容忍 ```json 围栏 / 前后废话）。失败返回 null。 */
export function extractJson(raw: string): unknown | null {
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf('{');
  if (start < 0) return null;
  // 从最后一个 } 往前找，尽量取完整对象
  const end = body.lastIndexOf('}');
  if (end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}
