"""Minimal client for the local GPT-SoVITS api_v2 server (start-tts.ps1)."""
import json
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = "http://127.0.0.1:9880"


def load_voice(name: str) -> dict:
    """A voices.json entry, with ref_audio resolved to an absolute path."""
    voice = json.loads((ROOT / "config" / "voices.json").read_text(encoding="utf-8"))[name]
    return {**voice, "ref_audio": str((ROOT / voice["ref_audio"]).resolve())}


def synthesize(text: str, ref_audio: str, prompt_text: str, prompt_lang: str = "en",
               text_lang: str = "en", speed: float = 1.0, seed: int = -1) -> bytes:
    """Return WAV bytes for `text` spoken in the voice of `ref_audio`."""
    body = {
        "text": text, "text_lang": text_lang,
        "ref_audio_path": str(ref_audio), "prompt_text": prompt_text, "prompt_lang": prompt_lang,
        "text_split_method": "cut5", "speed_factor": speed, "seed": seed, "media_type": "wav",
    }
    req = urllib.request.Request(f"{API}/tts", json.dumps(body).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=600) as r:
        return r.read()


def set_weights(gpt_path: str, sovits_path: str) -> None:
    """Switch the server to other (e.g. fine-tuned) GPT and SoVITS weights."""
    for kind, path in (("gpt", gpt_path), ("sovits", sovits_path)):
        q = urllib.parse.quote(str(Path(path).resolve()))
        with urllib.request.urlopen(f"{API}/set_{kind}_weights?weights_path={q}", timeout=600) as r:
            r.read()
