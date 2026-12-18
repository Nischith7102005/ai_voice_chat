"""A tiny fake Ollama server for the automated tests (not used in production).

    python tests/mock_ollama.py [port]
"""
import json, sys, time, asyncio
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse
import uvicorn

app = FastAPI()
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 11434

REPLY = ("Sure! I can help with that. Everything runs locally on your machine, "
         "so your words never leave this computer. Ask me anything else and "
         "I will keep the answers short and spoken friendly.")

@app.get("/api/version")
async def version():
    return {"version": "0.0.0-mock"}

@app.get("/api/tags")
async def tags():
    return {"models": [
        {"name": "llama3.2:latest", "size": 1234},
        {"name": "qwen2.5:3b", "size": 5678},
    ]}

@app.post("/api/chat")
async def chat(request: Request):
    body = await request.json()
    if not body.get("stream"):
        return {"message": {"role": "assistant", "content": REPLY}, "done": True}
    async def gen():
        # stream word-by-word with tiny delays to exercise incremental TTS
        for i, word in enumerate(REPLY.split(" ")):
            chunk = word if i == 0 else " " + word
            yield json.dumps({"message": {"role": "assistant", "content": chunk},
                              "done": False}) + "\n"
            await asyncio.sleep(0.03)
        yield json.dumps({"message": {"role": "assistant", "content": ""},
                          "done": True}) + "\n"
    return StreamingResponse(gen(), media_type="application/x-ndjson")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
