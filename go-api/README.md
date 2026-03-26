# Go API for Quiz Database

API service Golang de doc du lieu tu MySQL va tra JSON.

## 1) Cau hinh

Dat bien moi truong (neu khong dat se dung mac dinh):

- `APP_ADDR` (mac dinh `:8080`)
- `DB_HOST` (mac dinh `127.0.0.1`)
- `DB_PORT` (mac dinh `3306`)
- `DB_USER` (mac dinh `root`)
- `DB_PASSWORD` (mac dinh rong)
- `DB_NAME` (mac dinh `quiz_crawl_db`)

## 2) Cai dependency

```bash
go mod tidy
```

## 3) Chay API

```bash
go run .
```

## 4) Endpoint

- `GET /health`
- `GET /api/stats`
- `GET /api/quiz-types`
- `GET /api/quizzes?limit=20&offset=0&type=personality`
- `GET /api/quizzes/{quiz_id}`
- `GET /api/quizzes/{quiz_id}/questions`
- `GET /api/quizzes/{quiz_id}/results`
- `GET /api/quizzes/{quiz_id}/answers`

## 5) Vi du curl

```bash
curl http://localhost:8080/health
curl http://localhost:8080/api/stats
curl http://localhost:8080/api/quiz-types
curl "http://localhost:8080/api/quizzes?limit=10&offset=0"
curl http://localhost:8080/api/quizzes/<quiz_id>
curl http://localhost:8080/api/quizzes/<quiz_id>/questions
curl http://localhost:8080/api/quizzes/<quiz_id>/results
curl http://localhost:8080/api/quizzes/<quiz_id>/answers
```

## 6) Swagger Documentation

### Access Swagger UI

Open your browser and go to:
```
http://localhost:8080/swagger/
```

### Generate Swagger Docs (Optional)

To auto-generate OpenAPI/Swagger docs from code comments using swag CLI:

```bash
# Install swag CLI (one-time)
go install github.com/swaggo/swag/cmd/swag@latest

# Generate docs in docs/ folder
swag init -g main.go

# This creates docs/swagger.json and docs/swagger.yaml
```

**Note**: The API already serves Swagger UI with inline JSON spec at `/swagger/swagger.json`. 
The swag CLI is optional for auto-generating from comment annotations.
