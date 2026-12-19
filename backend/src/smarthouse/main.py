from fastapi import FastAPI

app = FastAPI(title="Smarthouse")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
