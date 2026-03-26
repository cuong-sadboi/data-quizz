package handlers

import (
	"context"
	"net/http"
	"strings"
)

// getQuizAnswersSimpleHandler godoc
// @Summary      Get quiz answers (simplified)
// @Description  Get flattened list of answers with question text
// @Tags         quizzes
// @Accept       json
// @Produce      json
// @Param        quiz_id  path      string  true  "Quiz ID (UUID)"
// @Success      200      {array}   simpleAnswer
// @Failure      400      {object}  errorResponse  "Invalid quiz ID"
// @Failure      404      {object}  errorResponse  "Quiz not found"
// @Failure      500      {object}  errorResponse
// @Router       /api/quizzes/{quiz_id}/answers [get]
func (a *App) getQuizAnswersSimpleHandler(w http.ResponseWriter, r *http.Request, quizID string) {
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

	questions, err := a.fetchQuestionsAndAnswers(ctx, quizID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query answers failed"})
		return
	}

	flat := make([]simpleAnswer, 0)
	answerID := 1
	for i, q := range questions {
		questionID := i + 1
		if q.OrderIndex >= 0 {
			questionID = q.OrderIndex + 1
		}

		questionText := ""
		if q.Title != nil {
			questionText = strings.TrimSpace(*q.Title)
		}
		if questionText == "" {
			questionText = q.QuestionKey
		}

		for _, ans := range q.Answers {
			text := ""
			if ans.Text != nil {
				text = strings.TrimSpace(*ans.Text)
			}

			isCorrect := false
			if ans.IsCorrect != nil {
				isCorrect = *ans.IsCorrect
			}

			flat = append(flat, simpleAnswer{
				ID:         answerID,
				QuestionID: questionID,
				Question:   questionText,
				Text:       text,
				IsCorrect:  isCorrect,
			})
			answerID++
		}
	}

	writeJSON(w, http.StatusOK, flat)
}
