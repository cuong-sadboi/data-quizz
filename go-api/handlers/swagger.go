package handlers

import (
	"fmt"
	"net/http"
)

func (a *App) ServeSwagger(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/swagger/" || r.URL.Path == "/swagger/index.html" {
		serveSwaggerUI(w)
		return
	}
	if r.URL.Path == "/swagger/swagger.json" {
		serveSwaggerJSON(w)
		return
	}
	http.NotFound(w, r)
}

func serveSwaggerUI(w http.ResponseWriter) {
	html := `<!DOCTYPE html>
<html>
<head>
    <title>Quiz API Swagger</title>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@3/swagger-ui.css">
</head>
<body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@3/swagger-ui-bundle.js"></script>
    <script src="https://unpkg.com/swagger-ui-dist@3/swagger-ui-standalone-preset.js"></script>
    <script>
        const ui = SwaggerUIBundle({
            url: "/swagger/swagger.json",
            dom_id: '#swagger-ui',
            deepLinking: true,
            presets: [
                SwaggerUIBundle.presets.apis,
                SwaggerUIStandalonePreset
            ],
            plugins: [
                SwaggerUIBundle.plugins.DownloadUrl
            ],
            layout: "StandaloneLayout"
        })
    </script>
</body>
</html>`
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprint(w, html)
}

func serveSwaggerJSON(w http.ResponseWriter) {
	swagger := `{
  "swagger": "2.0",
  "info": {
    "title": "Quiz API",
    "description": "API lay data quiz tu database MySQL",
    "termsOfService": "http://swagger.io/terms/",
    "contact": {
      "name": "API Support",
      "url": "http://www.swagger.io/support",
      "email": "support@swagger.io"
    },
    "license": {
      "name": "MIT",
      "url": "https://opensource.org/licenses/MIT"
    },
    "version": "1.0"
  },
  "host": "localhost:8080",
  "basePath": "/",
  "schemes": ["http", "https"],
  "consumes": ["application/json"],
  "produces": ["application/json"],
  "paths": {
    "/health": {
      "get": {
        "summary": "Health check",
        "description": "Check if API and database are working",
        "tags": ["health"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {
              "type": "object",
              "additionalProperties": {"type": "string"}
            }
          },
          "503": {
            "description": "Service Unavailable",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/quizzes": {
      "get": {
        "summary": "List quizzes",
        "description": "Get paginated list of quizzes with optional type filter",
        "tags": ["quizzes"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "parameters": [
          {
            "name": "limit",
            "in": "query",
            "description": "Number of results (default 20, max 100)",
            "type": "integer",
            "default": 20
          },
          {
            "name": "offset",
            "in": "query",
            "description": "Pagination offset (default 0)",
            "type": "integer",
            "default": 0
          },
          {
            "name": "type",
            "in": "query",
            "description": "Filter by quiz type",
            "type": "string"
          }
        ],
        "responses": {
          "200": {
            "description": "List of quizzes with pagination info"
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/stats": {
      "get": {
        "summary": "Get API stats",
        "description": "Get aggregated counts for quizzes, questions, answers and results",
        "tags": ["stats"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {"$ref": "#/definitions/apiStats"}
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/quiz-types": {
      "get": {
        "summary": "List quiz types",
        "description": "Get distinct quiz types with quiz counts",
        "tags": ["quizzes"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {
              "type": "array",
              "items": {"$ref": "#/definitions/quizTypeCount"}
            }
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/quizzes/{quiz_id}": {
      "get": {
        "summary": "Get quiz detail",
        "description": "Get full quiz details with questions and results",
        "tags": ["quizzes"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "parameters": [
          {
            "name": "quiz_id",
            "in": "path",
            "description": "Quiz ID (UUID)",
            "required": true,
            "type": "string"
          }
        ],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {"$ref": "#/definitions/quizDetail"}
          },
          "400": {
            "description": "Invalid quiz ID",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "404": {
            "description": "Quiz not found",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/quizzes/{quiz_id}/questions": {
      "get": {
        "summary": "Get quiz questions (simplified)",
        "description": "Get list of questions with options in simplified format",
        "tags": ["quizzes"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "parameters": [
          {
            "name": "quiz_id",
            "in": "path",
            "description": "Quiz ID (UUID)",
            "required": true,
            "type": "string"
          }
        ],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {
              "type": "array",
              "items": {"$ref": "#/definitions/simpleQuestion"}
            }
          },
          "400": {
            "description": "Invalid quiz ID",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "404": {
            "description": "Quiz not found",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/quizzes/{quiz_id}/results": {
      "get": {
        "summary": "Get quiz results (simplified)",
        "description": "Get list of quiz results in simplified format",
        "tags": ["quizzes"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "parameters": [
          {
            "name": "quiz_id",
            "in": "path",
            "description": "Quiz ID (UUID)",
            "required": true,
            "type": "string"
          }
        ],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {
              "type": "array",
              "items": {"$ref": "#/definitions/simpleResult"}
            }
          },
          "400": {
            "description": "Invalid quiz ID",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "404": {
            "description": "Quiz not found",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    },
    "/api/quizzes/{quiz_id}/answers": {
      "get": {
        "summary": "Get quiz answers (simplified)",
        "description": "Get flattened list of answers with question text",
        "tags": ["quizzes"],
        "consumes": ["application/json"],
        "produces": ["application/json"],
        "parameters": [
          {
            "name": "quiz_id",
            "in": "path",
            "description": "Quiz ID (UUID)",
            "required": true,
            "type": "string"
          }
        ],
        "responses": {
          "200": {
            "description": "OK",
            "schema": {
              "type": "array",
              "items": {"$ref": "#/definitions/simpleAnswer"}
            }
          },
          "400": {
            "description": "Invalid quiz ID",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "404": {
            "description": "Quiz not found",
            "schema": {"$ref": "#/definitions/errorResponse"}
          },
          "500": {
            "description": "Internal Server Error",
            "schema": {"$ref": "#/definitions/errorResponse"}
          }
        }
      }
    }
  },
  "definitions": {
    "errorResponse": {
      "type": "object",
      "properties": {
        "error": {
          "type": "string"
        }
      }
    },
    "simpleOption": {
      "type": "object",
      "properties": {
        "id": {"type": "integer"},
        "text": {"type": "string"},
        "isCorrect": {"type": "boolean"}
      }
    },
    "simpleQuestion": {
      "type": "object",
      "properties": {
        "id": {"type": "integer"},
        "question": {"type": "string"},
        "options": {
          "type": "array",
          "items": {"$ref": "#/definitions/simpleOption"}
        }
      }
    },
    "simpleResult": {
      "type": "object",
      "properties": {
        "id": {"type": "integer"},
        "title": {"type": "string"},
        "description": {"type": "string"}
      }
    },
    "simpleAnswer": {
      "type": "object",
      "properties": {
        "id": {"type": "integer"},
        "question_id": {"type": "integer"},
        "question": {"type": "string"},
        "text": {"type": "string"},
        "isCorrect": {"type": "boolean"}
      }
    },
    "quizTypeCount": {
      "type": "object",
      "properties": {
        "type": {"type": "string"},
        "count": {"type": "integer", "format": "int64"}
      }
    },
    "apiStats": {
      "type": "object",
      "properties": {
        "quizzes_count": {"type": "integer", "format": "int64"},
        "questions_count": {"type": "integer", "format": "int64"},
        "answers_count": {"type": "integer", "format": "int64"},
        "results_count": {"type": "integer", "format": "int64"}
      }
    },
    "quizDetail": {
      "type": "object",
      "properties": {
        "id": {"type": "string"},
        "external_id": {"type": "string"},
        "url": {"type": "string"},
        "quiz_type": {"type": "string"},
        "quiz_subtype": {"type": "string"},
        "title": {"type": "string"},
        "description": {"type": "string"},
        "captured_at": {"type": "string", "format": "date-time"}
      }
    }
  }
}`
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	fmt.Fprint(w, swagger)
}



