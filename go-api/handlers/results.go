package handlers

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
)

// getQuizResultsSimpleHandler godoc
// @Summary      Get quiz results (simplified)
// @Description  Get list of quiz results in simplified format
// @Tags         quizzes
// @Accept       json
// @Produce      json
// @Param        quiz_id  path      string  true  "Quiz ID (UUID)"
// @Success      200      {array}   simpleResult
// @Failure      400      {object}  errorResponse  "Invalid quiz ID"
// @Failure      404      {object}  errorResponse  "Quiz not found"
// @Failure      500      {object}  errorResponse
// @Router       /api/quizzes/{quiz_id}/results [get]
func (a *App) getQuizResultsSimpleHandler(w http.ResponseWriter, r *http.Request, quizID string) {
	quizID = strings.TrimSpace(quizID)
	if quizID == "" || strings.Contains(quizID, "/") {
		writeJSON(w, http.StatusBadRequest, errorResponse{Error: "invalid quiz id"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), defaultQueryTimeout)
	defer cancel()

	exists, err := a.quizExists(ctx, quizID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query quiz failed"})
		return
	}
	if !exists {
		writeJSON(w, http.StatusNotFound, errorResponse{Error: "quiz not found"})
		return
	}

	results, err := a.fetchResults(ctx, quizID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query results failed"})
		return
	}

	simplified := make([]simpleResult, 0, len(results))
	for i, item := range results {
		resultID := i + 1
		if item.OrderIndex >= 0 {
			resultID = item.OrderIndex + 1
		}

		title := ""
		if item.Title != nil {
			title = strings.TrimSpace(*item.Title)
		}

		description := ""
		if item.Description != nil {
			description = strings.TrimSpace(*item.Description)
		}

		simplified = append(simplified, simpleResult{
			ID:          resultID,
			Title:       title,
			Description: description,
		})
	}

	writeJSON(w, http.StatusOK, simplified)
}

func (a *App) fetchResults(ctx context.Context, quizID string) ([]result, error) {
	rows, err := a.db.QueryContext(ctx, `
        SELECT id, result_key, order_index, title, description, score_min, score_max, score_required, extra_json
        FROM quiz_results
        WHERE quiz_id = ?
        ORDER BY order_index ASC
    `, quizID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	results := []result{}
	for rows.Next() {
		var (
			item          result
			title         sql.NullString
			description   sql.NullString
			scoreMin      sql.NullFloat64
			scoreMax      sql.NullFloat64
			scoreRequired sql.NullFloat64
			extraJSON     []byte
		)

		if err := rows.Scan(
			&item.ID,
			&item.ResultKey,
			&item.OrderIndex,
			&title,
			&description,
			&scoreMin,
			&scoreMax,
			&scoreRequired,
			&extraJSON,
		); err != nil {
			return nil, err
		}

		item.Title = nullStringPtr(title)
		item.Description = nullStringPtr(description)
		item.ScoreMin = nullFloat64Ptr(scoreMin)
		item.ScoreMax = nullFloat64Ptr(scoreMax)
		item.ScoreRequired = nullFloat64Ptr(scoreRequired)
		item.Extra = rawJSON(extraJSON)

		results = append(results, item)
	}

	if err := rows.Err(); err != nil {
		return nil, err
	}

	return results, nil
}



