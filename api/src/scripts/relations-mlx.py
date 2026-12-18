"""Offline MLX reader. One local JSON request per line. No sessions or tools."""
import json
import os
import sys

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")

from mlx_lm import load, generate
from mlx_lm.sample_utils import make_sampler

model, tokenizer = load(os.path.expanduser("~/.cache/adr008-business/model"))
for line in sys.stdin:
    system, packet = json.loads(line)
    prompt = tokenizer.apply_chat_template(
        [{"role": "system", "content": system},
         {"role": "user", "content": json.dumps(packet, ensure_ascii=False, separators=(",", ":"))}],
        tokenize=False, add_generation_prompt=True, enable_thinking=False)
    result = generate(model, tokenizer, prompt=prompt, max_tokens=650, verbose=False,
                      sampler=make_sampler(temp=0))
    try:
        output = json.loads(result.split("</think>")[-1].strip().removeprefix("```json").removesuffix("```").strip())
    except ValueError:
        output = None
    print(json.dumps(output, ensure_ascii=False), flush=True)
