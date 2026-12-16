"""Offline CPU encoder. Only JSON on stdin/stdout, no document or vector cache."""
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


def checked(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("Unexpected local model revision")
    return str(path)


def encode(root, documents):
    versions = {
        "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26":
            "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc",
        "7dfbf1966ebf99d471c3796e9b457329d2b2182b817e144f1e904b957745c839":
            "b665f3bba56c3119bc76ba131ebcc544d720a7408cb11581bdf354aaa0198d43",
    }
    config = (root / "tokenizer.json").read_bytes()
    digest = versions[hashlib.sha256(config).hexdigest()]
    tokenizer = Tokenizer.from_str(config.decode())
    tokenizer.no_truncation()
    tokenizer.no_padding()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    session = ort.InferenceSession(checked(root / "onnx/model_quantized.onnx", digest),
        sess_options=opts, providers=["CPUExecutionProvider"])
    for text in documents:
        ids = tokenizer.encode(text, add_special_tokens=False).ids
        if not ids:
            yield []
            continue
        # Non-overlapping windows evenly spaced throughout the available text.
        n = min(6, max(1, len(ids) // 254))
        starts = np.linspace(0, max(0, len(ids) - 254), n, dtype=int)
        batch = np.array([[101] + ids[i:i+254] + [102] for i in starts], dtype=np.int64)
        vectors = session.run(["last_hidden_state"], {
            "input_ids": batch, "attention_mask": np.ones_like(batch),
            "token_type_ids": np.zeros_like(batch)})[0][:, 0, :]
        vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)
        yield vectors.round(6).tolist()



if __name__ == "__main__":
    json.dump(list(encode(Path(sys.argv[1]), json.load(sys.stdin))), sys.stdout, allow_nan=False)
