#!/bin/bash
# =============================================================================
# laptop-worker 专用 claude CLI 包装器（本文件不含任何密钥）
#
# 目标网关：bella（https://bella-openapi.ke.com）——2026-12-07 用户指定 staged 走 bella。
# 网关地址与 token 从机器现有 Claude Code 用户级配置 ~/.claude/settings.json 的
# env 块读取（运行时读取，本文件不落密钥）。
# 背景：src/providers/claudeCliLlm.ts 的 oauthEnv() 会剥离 ANTHROPIC_* 子进程变量
# （默认 OAuth 直连），本包装器在其后恢复 bella 网关 env。
# 缺网关 / 缺 token / 缺本机 CLI / 目标模型不符 → 失败退出，绝不回退到其他模型或网关。
# =============================================================================
set -u
# systemd 服务没配 User= 时不设 HOME（2026-12-14 cloud-worker-14 因此每次 exit 1）：按当前用户兜底
HOME="${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)}"
HOME="${HOME:-$(eval echo ~)}"
export HOME
SETTINGS_FILE="$HOME/.claude/settings.json"
# REAL_CLAUDE 可用 CLAUDE_CLI_REAL_BIN 覆盖（仅离线测试用；默认本机真实 claude CLI）
REAL_CLAUDE="${CLAUDE_CLI_REAL_BIN:-$HOME/.nvm/versions/node/v22.22.2/bin/claude}"
REQUIRED_BASE_PREFIX="https://bella-openapi.ke.com"

read_settings_env() {
  /usr/bin/python3 - "$SETTINGS_FILE" "$1" <<'PYEOF'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
    print(d.get("env", {}).get(sys.argv[2], ""))
except Exception:
    print("")
PYEOF
}

SLOT_TOKEN="${MN_BELLA_SLOT_TOKEN:-}"
unset MN_BELLA_SLOT_TOKEN
BASE_URL="$(read_settings_env ANTHROPIC_BASE_URL)"
TOKEN="${SLOT_TOKEN:-$(read_settings_env ANTHROPIC_AUTH_TOKEN)}"
[ -n "$BASE_URL" ] || { echo "[claude-cli-wrapper] FATAL: settings.json 缺 ANTHROPIC_BASE_URL（bella 网关）" >&2; exit 3; }
case "$BASE_URL" in
  "$REQUIRED_BASE_PREFIX"|"$REQUIRED_BASE_PREFIX/"*|"$REQUIRED_BASE_PREFIX:443"|"$REQUIRED_BASE_PREFIX:443/"*) ;;
  *) echo "[claude-cli-wrapper] FATAL: 网关必须为 $REQUIRED_BASE_PREFIX" >&2; exit 5 ;;
esac
[ -n "$TOKEN" ]    || { echo "[claude-cli-wrapper] FATAL: settings.json 缺 ANTHROPIC_AUTH_TOKEN" >&2; exit 3; }
[ -x "$REAL_CLAUDE" ] || { echo "[claude-cli-wrapper] FATAL: 本机无 claude CLI: $REAL_CLAUDE" >&2; exit 3; }

# 目标模型校验：claudeCliLlm 总是传 --model；
# 允许 glm-5.3-flash（主路由）与 deepseek-v4.1-flash（归档批次 429/529 降级，见
# content-pipeline/api/src/lib/archiveBatch.ts——由 provider 层判定后才传此值）。
# 其他值或缺失 → 失败（不静默回退 sonnet 等其他模型）
MODEL=""; prev=""
for a in "$@"; do
  [ "$prev" = "--model" ] && MODEL="$a"
  prev="$a"
done
MODEL="${MODEL:-${MN_STAGED_CLAUDE_MODEL:-}}"
if [ -n "$SLOT_TOKEN" ]; then
  case "$MODEL" in
    glm-5.3-flash|GLM-5.3-Flash) ;;
    *) echo "[claude-cli-wrapper] pooled account model denied" >&2; exit 4 ;;
  esac
fi
case "$MODEL" in
  glm-5.3-flash|GLM-5.3-Flash|deepseek-v4.1-flash) ;;
  *) echo "[claude-cli-wrapper] FATAL: 目标模型不符（got: ${MODEL:-<missing>}，要求 glm-5.3-flash 或归档降级 deepseek-v4.1-flash）" >&2; exit 4 ;;
esac

export ANTHROPIC_BASE_URL="$BASE_URL"
export ANTHROPIC_AUTH_TOKEN="$TOKEN"
# 辅助请求（标题/摘要/haiku 槽位等）也全部约束到当前模型，禁止其他模型
export ANTHROPIC_MODEL="$MODEL"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="$MODEL"
export ANTHROPIC_SMALL_FAST_MODEL="$MODEL"
export ANTHROPIC_DEFAULT_OPUS_MODEL="$MODEL"
export ANTHROPIC_DEFAULT_SONNET_MODEL="$MODEL"
# 交换任务不允许 settings.json 的额外请求体覆盖指定模型。
EXCHANGE="${MN_MEETING_EXCHANGE:-0}"
unset MN_MEETING_EXCHANGE
if [ "$EXCHANGE" = 1 ]; then
  unset CLAUDE_CODE_EXTRA_BODY
else
  EXTRA_BODY="$(read_settings_env CLAUDE_CODE_EXTRA_BODY)"
  [ -n "$EXTRA_BODY" ] && export CLAUDE_CODE_EXTRA_BODY="$EXTRA_BODY"
fi
# 与 claudeCliRunner.claudeCliEnv 的网关分支一致：限制 thinking 预算，防 GLM 长思考拖穿超时
export MAX_THINKING_TOKENS="${MAX_THINKING_TOKENS:-1024}"
# 屏蔽用户级 settings env 的其余变量（防止意外改道/模型重映射）；只读 project。
# base/token 已由本包装器显式注入，bella 网关因此是唯一来源。
set -- "$@" --setting-sources project

# 是否请求了 JSON 最终结果输出（仅精确匹配 json；stream-json/text 不做改写）
WANTS_JSON=0; prev=""
for a in "$@"; do
  case "$prev" in
    --output-format) [ "$a" = "json" ] && WANTS_JSON=1 ;;
  esac
  case "$a" in
    --output-format=json) WANTS_JSON=1 ;;
  esac
  prev="$a"
done

# 最小审计：仅时间、网关 hostname、请求模型、exit code、gw_status。无正文、无凭证。
AUDIT_LOG="$HOME/worker/claude-cli-audit.log"
touch "$AUDIT_LOG" 2>/dev/null || AUDIT_LOG="${TMPDIR:-/tmp}/claude-cli-audit.log"
GW_HOST="$(printf '%s' "$BASE_URL" | sed -E 's#^https?://([^/]+).*#\1#')"

# 结构化网关状态识别：只扫错误控制面（CLI stderr / JSON 的 type=error、is_error、
# subtype=error_* 元素的结构化字段），锚定模式匹配真实 HTTP 429/529。
# 成功会议正文绝不进入这里；输出仅 "429"/"529" 或空，不含任何其他内容。
detect_gw_status() {
  /usr/bin/python3 - "$1" "$2" "$EXCHANGE" <<'PYEOF'
import json, re, sys
pats = [r'\bAPI Error\b[^\n]{0,120}?\b(429|529)\b',
        r'\bHTTP status\b[^\n]{0,40}?\b(429|529)\b',
        r'"status"\s*:\s*(429|529)\b',
        r'\boverloaded_error\b[^\n]{0,120}?\b(529)\b',
        r'\bgw_status=(429|529)\b']
texts = []
try:
    texts.append(open(sys.argv[2], encoding='utf-8', errors='replace').read())
except Exception:
    pass
try:
    with open(sys.argv[1], encoding='utf-8', errors='replace') as f:
        parsed = json.load(f)
except Exception:
    parsed = None
els = parsed if isinstance(parsed, list) else ([parsed] if isinstance(parsed, dict) else [])
for e in els:
    if not isinstance(e, dict):
        continue
    if e.get('type') == 'error' or e.get('is_error') is True or (isinstance(e.get('subtype'), str) and e['subtype'].startswith('error_')):
        for field in ('result', 'subtype', 'error'):
            v = e.get(field)
            if v is None:
                continue
            texts.append(v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
if sys.argv[3] == '1':
    # Keep exchange diagnostics anchored to gateway errors. Never promote arbitrary text to a status.
    pats = [r'^(?:HTTP(?: status|/\d(?:\.\d)?)?[: ]+|API Error:\s*)(429|529)(?=\s|$)']
for t in texts:
    for p in pats:
        m = re.search(p, t or '')
        if m:
            print(m.group(1))
            sys.exit(0)
sys.exit(0)
PYEOF
}

if [ "$WANTS_JSON" -eq 0 ]; then
  # 原透传路径：stdout/stderr/exit code 原样
  "$REAL_CLAUDE" "$@"
  rc=$?
  printf '%s host=%s model=%s exit=%s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$GW_HOST" "$MODEL" "$rc" >> "$AUDIT_LOG"
  exit $rc
fi

# JSON 输出路径：stdout 暂存后归一化。
# 兼容两种形状：
#   1) 单个最终结果对象（含 result 键 / type=result）→ 原样写回
#   2) 事件数组（assistant 等事件 + 结尾 type=result）→ 取最后一个 type=result 完整对象写回
#      （保留 result、usage、modelUsage、is_error 等全部字段）
# 没有有效结果 → 明确非零失败（exit 6），不把数组头几行当结果。
OUT_FILE="$(mktemp "${TMPDIR:-/tmp}/claude-cli-out.XXXXXX")"
ERR_FILE="$(mktemp "${TMPDIR:-/tmp}/claude-cli-err.XXXXXX")"
trap 'rm -f "$OUT_FILE" "$ERR_FILE"' EXIT
"$REAL_CLAUDE" "$@" >"$OUT_FILE" 2>"$ERR_FILE"
rc=$?

if [ "$rc" -ne 0 ]; then
  # CLI/管道错误：原样转发 stderr/stdout 与退出码，绝不改写；额外给结构化 gw_status 标记
  cat "$ERR_FILE" >&2
  cat "$OUT_FILE"
  GW_STATUS="$(detect_gw_status "$OUT_FILE" "$ERR_FILE")"
  [ -n "$GW_STATUS" ] && printf '[claude-cli-wrapper] gw_status=%s\n' "$GW_STATUS" >&2
  printf '%s host=%s model=%s exit=%s gw_status=%s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$GW_HOST" "$MODEL" "$rc" "${GW_STATUS:-none}" >> "$AUDIT_LOG"
  exit $rc
fi

/usr/bin/python3 - "$OUT_FILE" <<'PYEOF'
import json, sys, os
try:
    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        raw = f.read()
    parsed = json.loads(raw)
except Exception:
    sys.stderr.write("[claude-cli-wrapper] FATAL: stdout 不是合法 JSON（--output-format json 已请求）\n")
    sys.exit(6)

def is_result_obj(e):
    return isinstance(e, dict) and (e.get("type") == "result" or "result" in e)

if isinstance(parsed, dict) and is_result_obj(parsed):
    json.dump(parsed, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.exit(0)

if isinstance(parsed, list):
    for el in reversed(parsed):
        if is_result_obj(el):
            json.dump(el, sys.stdout, ensure_ascii=False)
            sys.stdout.write("\n")
            sys.exit(0)

sys.stderr.write("[claude-cli-wrapper] FATAL: JSON 输出中没有 type=result 结果对象\n")
sys.exit(6)
PYEOF
nrc=$?

GW_STATUS="$(detect_gw_status "$OUT_FILE" "$ERR_FILE")"
[ -n "$GW_STATUS" ] && printf '[claude-cli-wrapper] gw_status=%s\n' "$GW_STATUS" >&2
printf '%s host=%s model=%s exit=%s gw_status=%s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$GW_HOST" "$MODEL" "$nrc" "${GW_STATUS:-none}" >> "$AUDIT_LOG"
exit $nrc
