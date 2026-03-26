package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

// listQuizzesHandler godoc
// @Summary      List quizzes
// @Description  Get paginated list of quizzes with optional type filter
// @Tags         quizzes
// @Accept       json
// @Produce      json
// @Param        limit   query    int     false  "Number of results (default 20, max 100)"  default(20)
// @Param        offset  query    int     false  "Pagination offset (default 0)"             default(0)
// @Param        type    query    string  false  "Filter by quiz type"
// @Success      200     {object}  map[string]interface{}
// @Failure      500     {object}  errorResponse
// @Router       /api/quizzes [get]
func (a *App) ListQuizzes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, errorResponse{Error: "method not allowed"})
		return
	}

	limit := parseBoundedInt(r.URL.Query().Get("limit"), 100, 1, 100)
	offset := parseBoundedInt(r.URL.Query().Get("offset"), 0, 0, 1_000_000)
	quizType := strings.TrimSpace(r.URL.Query().Get("type"))

	baseQuery := `
        SELECT id, external_id, url, quiz_type, quiz_subtype, title, description, captured_at
        FROM quizzes
    `
	args := []any{}

	if quizType != "" {
		baseQuery += " WHERE quiz_type = ?"
		args = append(args, quizType)
	}

	baseQuery += " ORDER BY captured_at DESC LIMIT ? OFFSET ?"
	args = append(args, limit, offset)

	ctx, cancel := context.WithTimeout(r.Context(), defaultQueryTimeout)
	defer cancel()

	rows, err := a.db.QueryContext(ctx, baseQuery, args...)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query quizzes failed"})
		return
	}
	defer rows.Close()

	out := make([]quizListItem, 0, limit)
	for rows.Next() {
		var (
			item        quizListItem
			externalID  sql.NullString
			url         sql.NullString
			quizSubtype sql.NullString
			title       sql.NullString
			description sql.NullString
			capturedAt  sql.NullTime
		)

		if err := rows.Scan(
			&item.ID,
			&externalID,
			&url,
			&item.QuizType,
			&quizSubtype,
			&title,
			&description,
			&capturedAt,
		); err != nil {
			writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "scan quizzes failed"})
			return
		}

		item.ExternalID = nullStringPtr(externalID)
		item.URL = nullStringPtr(url)
		item.QuizSubtype = nullStringPtr(quizSubtype)
		item.Title = nullStringPtr(title)
		item.Description = nullStringPtr(description)
		item.CapturedAt = nullTimePtr(capturedAt)

		out = append(out, item)
	}

	if err := rows.Err(); err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "read quizzes failed"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"limit":  limit,
		"offset": offset,
		"data":   out,
	})
}

// getQuizDetailHandler godoc
// @Summary      Get quiz detail
// @Description  Get full quiz details with questions and results
// @Tags         quizzes
// @Accept       json
// @Produce      json
// @Param        quiz_id  path      string  true  "Quiz ID (UUID)"
// @Success      200      {object}  quizDetail
// @Failure      400      {object}  errorResponse  "Invalid quiz ID"
// @Failure      404      {object}  errorResponse  "Quiz not found"
// @Failure      500      {object}  errorResponse
// @Router       /api/quizzes/{quiz_id} [get]
func (a *App) GetQuizDetail(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, errorResponse{Error: "method not allowed"})
		return
	}

	pathPart := strings.TrimPrefix(r.URL.Path, "/api/quizzes/")
	pathPart = strings.TrimSpace(pathPart)
	if pathPart == "" {
		writeJSON(w, http.StatusBadRequest, errorResponse{Error: "invalid quiz id"})
		return
	}

	if strings.HasSuffix(pathPart, "/questions") {
		a.getQuizQuestionsSimpleHandler(w, r, strings.TrimSuffix(pathPart, "/questions"))
		return
	}

	if strings.HasSuffix(pathPart, "/results") {
		a.getQuizResultsSimpleHandler(w, r, strings.TrimSuffix(pathPart, "/results"))
		return
	}

	if strings.HasSuffix(pathPart, "/answers") {
		a.getQuizAnswersSimpleHandler(w, r, strings.TrimSuffix(pathPart, "/answers"))
		return
	}

	id := pathPart
	if strings.Contains(id, "/") {
		writeJSON(w, http.StatusBadRequest, errorResponse{Error: "invalid quiz id"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), defaultQueryTimeout)
	defer cancel()

	detail, err := a.fetchQuizDetail(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, errorResponse{Error: "quiz not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query quiz detail failed"})
		return
	}

	writeJSON(w, http.StatusOK, detail)
}

func (a *App) quizExists(ctx context.Context, quizID string) (bool, error) {
	var id string
	err := a.db.QueryRowContext(ctx, `SELECT id FROM quizzes WHERE id = ? LIMIT 1`, quizID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (a *App) fetchQuizDetail(ctx context.Context, quizID string) (*quizDetail, error) {
	queryQuiz := `
        SELECT id, external_id, url, quiz_type, quiz_subtype, title, description, settings_json, captured_at
        FROM quizzes
        WHERE id = ?
        LIMIT 1
    `

	var (
		q            quizDetail
		externalID   sql.NullString
		url          sql.NullString
		quizSubtype  sql.NullString
		title        sql.NullString
		description  sql.NullString
		settingsJSON []byte
		capturedAt   sql.NullTime
	)

	err := a.db.QueryRowContext(ctx, queryQuiz, quizID).Scan(
		&q.ID,
		&externalID,
		&url,
		&q.QuizType,
		&quizSubtype,
		&title,
		&description,
		&settingsJSON,
		&capturedAt,
	)
	if err != nil {
		return nil, err
	}

	q.ExternalID = nullStringPtr(externalID)
	q.URL = nullStringPtr(url)
	q.QuizSubtype = nullStringPtr(quizSubtype)
	q.Title = nullStringPtr(title)
	q.Description = nullStringPtr(description)
	q.Settings = rawJSON(settingsJSON)
	q.CapturedAt = nullTimePtr(capturedAt)

	questions, err := a.fetchQuestionsAndAnswers(ctx, quizID)
	if err != nil {
		return nil, err
	}
	q.Questions = questions

	results, err := a.fetchResults(ctx, quizID)
	if err != nil {
		return nil, err
	}
	q.Results = results

	return &q, nil
}



