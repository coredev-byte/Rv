# Voz local e grátis (Kokoro). Fica aberto e recebe um pedido por linha, em JSON:
#   {"id": "abc", "texto": "...", "voz": "pm_alex", "arquivo": "C:/.../abc.wav"}
# e responde uma linha: {"id": "abc", "ok": true} ou {"id": "abc", "ok": false, "erro": "..."}
# Carregar o modelo uma vez só deixa cada fala bem mais rápida.
import json
import sys

import numpy as np
import soundfile as sf
from kokoro import KPipeline

# No Windows o padrão é cp1252: sem isso os acentos chegam quebrados e a voz fala errado
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

pipeline = KPipeline(lang_code="p")  # p = português do Brasil
print(json.dumps({"pronto": True}), flush=True)

for linha in sys.stdin:
    pedido = None
    try:
        pedido = json.loads(linha)
        pedacos = [audio for _, _, audio in pipeline(pedido["texto"], voice=pedido.get("voz", "pm_alex"), speed=pedido.get("velocidade", 1.05))]
        sf.write(pedido["arquivo"], np.concatenate(pedacos), 24000)
        print(json.dumps({"id": pedido["id"], "ok": True}), flush=True)
    except Exception as e:  # nunca derruba o processo por causa de uma fala
        print(json.dumps({"id": pedido.get("id") if isinstance(pedido, dict) else None, "ok": False, "erro": str(e)}), flush=True)
