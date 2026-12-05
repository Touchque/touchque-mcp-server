"""A small notes app: sign in, keep notes, delete the account."""
from flask import Flask, jsonify, request, session
from touchque import guard_input_from_headers, run_guard
from touchque.contrib.flask import guard_response

USERS = {"ada@example.com": "lovelace", "alan@example.com": "turing"}
NOTES = {"ada@example.com": ["first note"], "alan@example.com": []}


def create_app():
    app = Flask(__name__)
    app.secret_key = "dev-only-secret"

    def current_user():
        return session.get("email")

    @app.post("/login")
    def login():
        body = request.get_json(silent=True) or {}
        email, password = body.get("email"), body.get("password")
        if USERS.get(email) != password:
            return jsonify(error="wrong email or password"), 401
        session["email"] = email
        return jsonify(ok=True)

    @app.get("/notes")
    def list_notes():
        email = current_user()
        if not email:
            return jsonify(error="not signed in"), 401
        return jsonify(notes=NOTES.get(email, []))

    @app.post("/notes")
    def add_note():
        email = current_user()
        if not email:
            return jsonify(error="not signed in"), 401
        text = (request.get_json(silent=True) or {}).get("text", "").strip()
        if not text:
            return jsonify(error="text is required"), 400
        NOTES.setdefault(email, []).append(text)
        return jsonify(notes=NOTES[email]), 201

    @app.post("/account/delete")
    def delete_account():
        email = current_user()
        if not email:
            return jsonify(error="not signed in"), 401
        if (request.get_json(silent=True) or {}).get("confirm") != "DELETE":
            return jsonify(error='send {"confirm": "DELETE"}'), 400
        result = run_guard(
            None, email, "DELETE_ACCOUNT",
            details={"Account": email},
            ip=request.remote_addr, user_agent=request.headers.get("User-Agent"),
            **guard_input_from_headers(request.headers.get),
        )
        if "approved" not in result:
            status, headers, body = guard_response(result, lambda r: {"error": r["message"]})
            return jsonify(body), status, headers
        USERS.pop(email, None)
        NOTES.pop(email, None)
        session.clear()
        return jsonify(deleted=True)

    return app


if __name__ == "__main__":
    create_app().run(port=5000)
