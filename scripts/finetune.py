"""Headless GPT-SoVITS (v2ProPlus) fine-tune for one voice, mirroring the WebUI's steps.

Usage (GPT-SoVITS venv; stop the TTS server first, training needs the VRAM):
  vendor/GPT-SoVITS/.venv/Scripts/python.exe scripts/finetune.py <voice> [--sovits-epochs 8] [--gpt-epochs 15]
      [--sovits-batch 4] [--gpt-batch 4] [--steps prep,sovits,gpt]

Input : data/voices/<voice>/<voice>.txt (file|speaker|lang|text) + audios/
Output: vendor/GPT-SoVITS/SoVITS_weights_v2ProPlus/<voice>_e*.pth
        vendor/GPT-SoVITS/GPT_weights_v2ProPlus/<voice>-e*.ckpt
Intermediate features go to vendor/GPT-SoVITS/logs/<voice>/ (re-runs skip finished prep steps).
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
GSV = ROOT / "vendor" / "GPT-SoVITS"
PY = sys.executable
VERSION = "v2ProPlus"
PRE = "GPT_SoVITS/pretrained_models"


def run(script: str, env: dict, *args: str):
    full = {**os.environ, **env, "version": VERSION, "is_half": "True", "PYTHONUTF8": "1",
            "PYTHONIOENCODING": "utf-8", "PYTHONPATH": os.pathsep.join([str(GSV), str(GSV / "GPT_SoVITS")]), "_CUDA_VISIBLE_DEVICES": "0", "i_part": "0", "all_parts": "1"}
    print(f"\n=== {script} {' '.join(args)}", flush=True)
    subprocess.run([PY, "-s", script, *args], cwd=GSV, env=full, check=True)


def prep(voice: str, opt_dir: Path):
    voice_dir = ROOT / "data" / "voices" / voice
    base = {"inp_text": str(voice_dir / f"{voice}.txt"), "inp_wav_dir": str(voice_dir / "audios"),
            "exp_name": voice, "opt_dir": str(opt_dir)}
    text = opt_dir / "2-name2text.txt"
    if not text.exists() or text.stat().st_size < 10:
        run("GPT_SoVITS/prepare_datasets/1-get-text.py", {**base, "bert_pretrained_dir": f"{PRE}/chinese-roberta-wwm-ext-large"})
        (opt_dir / "2-name2text-0.txt").replace(text)
    if not any((opt_dir / "4-cnhubert").glob("*.pt")):
        run("GPT_SoVITS/prepare_datasets/2-get-hubert-wav32k.py", {**base, "cnhubert_base_dir": f"{PRE}/chinese-hubert-base"})
    if not any((opt_dir / "7-sv_cn").glob("*.pt")):
        run("GPT_SoVITS/prepare_datasets/2-get-sv.py", {**base, "sv_path": f"{PRE}/sv/pretrained_eres2netv2w24s4ep4.ckpt"})
    sem = opt_dir / "6-name2semantic.tsv"
    if not sem.exists() or sem.stat().st_size < 31:
        run("GPT_SoVITS/prepare_datasets/3-get-semantic.py", {**base, "pretrained_s2G": f"{PRE}/v2Pro/s2Gv2ProPlus.pth",
                                                             "s2config_path": f"GPT_SoVITS/configs/s2{VERSION}.json"})
        part = (opt_dir / "6-name2semantic-0.tsv").read_text(encoding="utf-8").strip("\n")
        sem.write_text("item_name\tsemantic_audio\n" + part + "\n", encoding="utf-8")
        (opt_dir / "6-name2semantic-0.tsv").unlink()


def train_sovits(voice: str, opt_dir: Path, epochs: int, batch: int):
    data = json.loads((GSV / f"GPT_SoVITS/configs/s2{VERSION}.json").read_text(encoding="utf-8"))
    t = data["train"]
    t.update(batch_size=batch, epochs=epochs, text_low_lr_rate=0.4, pretrained_s2G=f"{PRE}/v2Pro/s2Gv2ProPlus.pth",
             pretrained_s2D=f"{PRE}/v2Pro/s2Dv2ProPlus.pth", if_save_latest=True, if_save_every_weights=True,
             save_every_epoch=max(1, epochs // 2), gpu_numbers="0", grad_ckpt=False, lora_rank=32)
    data["model"]["version"] = VERSION
    data["data"]["exp_dir"] = data["s2_ckpt_dir"] = str(opt_dir)
    data["save_weight_dir"] = f"SoVITS_weights_{VERSION}"
    data["name"] = voice
    data["version"] = VERSION
    (opt_dir / f"logs_s2_{VERSION}").mkdir(parents=True, exist_ok=True)
    cfg = opt_dir / "tmp_s2.json"
    cfg.write_text(json.dumps(data), encoding="utf-8")
    run("GPT_SoVITS/s2_train.py", {}, "--config", str(cfg))


def train_gpt(voice: str, opt_dir: Path, epochs: int, batch: int):
    data = yaml.safe_load((GSV / "GPT_SoVITS/configs/s1longer-v2.yaml").read_text(encoding="utf-8"))
    data["train"].update(batch_size=batch, epochs=epochs, save_every_n_epoch=max(1, epochs // 3), if_save_every_weights=True,
                         if_save_latest=True, if_dpo=False, half_weights_save_dir=f"GPT_weights_{VERSION}", exp_name=voice)
    data["pretrained_s1"] = f"{PRE}/s1v3.ckpt"
    data["train_semantic_path"] = str(opt_dir / "6-name2semantic.tsv")
    data["train_phoneme_path"] = str(opt_dir / "2-name2text.txt")
    data["output_dir"] = str(opt_dir / f"logs_s1_{VERSION}")
    (opt_dir / "logs_s1").mkdir(parents=True, exist_ok=True)
    cfg = opt_dir / "tmp_s1.yaml"
    cfg.write_text(yaml.dump(data, default_flow_style=False), encoding="utf-8")
    run("GPT_SoVITS/s1_train.py", {"hz": "25hz"}, "--config_file", str(cfg))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("voice")
    ap.add_argument("--sovits-epochs", type=int, default=8)
    ap.add_argument("--gpt-epochs", type=int, default=15)
    ap.add_argument("--sovits-batch", type=int, default=4)
    ap.add_argument("--gpt-batch", type=int, default=4)
    ap.add_argument("--steps", default="prep,sovits,gpt")
    a = ap.parse_args()
    opt_dir = GSV / "logs" / a.voice
    opt_dir.mkdir(parents=True, exist_ok=True)
    steps = a.steps.split(",")
    # The WebUI creates these at startup; the trainers fail to save without them.
    for d in (f"SoVITS_weights_{VERSION}", f"GPT_weights_{VERSION}"):
        (GSV / d).mkdir(exist_ok=True)
    if "prep" in steps:
        prep(a.voice, opt_dir)
    if "sovits" in steps:
        train_sovits(a.voice, opt_dir, a.sovits_epochs, a.sovits_batch)
    if "gpt" in steps:
        train_gpt(a.voice, opt_dir, a.gpt_epochs, a.gpt_batch)
    print("\nWeights:")
    for d in (f"SoVITS_weights_{VERSION}", f"GPT_weights_{VERSION}"):
        for f in sorted((GSV / d).glob(f"{a.voice}*")):
            print(" ", f.relative_to(ROOT))


if __name__ == "__main__":
    main()
