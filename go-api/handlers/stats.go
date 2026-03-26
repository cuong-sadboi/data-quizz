package handlers

import (
	"context"
	"database/sql"
	"net/http"
)

// getStatsHandler godoc
// @Summary      Get API stats
// @Description  Get aggregated counts for quizzes, questions, answers and results
// @Tags         stats
// @Accept       json
// @Produce      json
// @Success      200  {object}  apiStats
// @Failure      500  {object}  errorResponse
// @Router       /api/stats [get]
func (a *App) GetStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, errorResponse{Error: "method not allowed"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), defaultQueryTimeout)
	defer cancel()

	stats, err := a.fetchStats(ctx)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query stats failed"})
		return
	}

	writeJSON(w, http.StatusOK, stats)
}

// listQuizTypesHandler godoc
// @Summary      List quiz types
// @Description  Get distinct quiz types with quiz counts
// @Tags         quizzes
// @Accept       json
// @Produce      json
// @Success      200  {array}   quizTypeCount
// @Failure      500  {object}  errorResponse
// @Router       /api/quiz-types [get]
func (a *App) ListQuizTypes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, errorResponse{Error: "method not allowed"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), defaultQueryTimeout)
	defer cancel()

	rows, err := a.db.QueryContext(ctx, `
		SELECT quiz_type, COUNT(*)
		FROM quizzes
		GROUP BY quiz_type
		ORDER BY COUNT(*) DESC, quiz_type ASC
	`)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query quiz types failed"})
		return
	}
	defer rows.Close()

	out := make([]quizTypeCount, 0, 8)
	for rows.Next() {
		var item quizTypeCount
		var quizType sql.NullString
		if err := rows.Scan(&quizType, &item.Count); err != nil {
			writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "scan quiz types failed"})
			return
		}

		if quizType.Valid {
			item.Type = quizType.String
		}
		out = append(out, item)
	}

	if err := rows.Err(); err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "read quiz types failed"})
		return
	}

	writeJSON(w, http.StatusOK, out)
}

func (a *App) fetchStats(ctx context.Context) (apiStats, error) {
	var stats apiStats
	err := a.db.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(*) FROM quizzes) AS quizzes_count,
			(SELECT COUNT(*) FROM quiz_questions) AS questions_count,
			(SELECT COUNT(*) FROM quiz_answers) AS answers_count,
			(SELECT COUNT(*) FROM quiz_results) AS results_count
	`).Scan(
		&stats.QuizzesCount,
		&stats.QuestionsCount,
		&stats.AnswersCount,
		&stats.ResultsCount,
	)
	return stats, err
}
