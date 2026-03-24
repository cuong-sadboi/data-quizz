package handlers

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
)

// getQuizQuestionsSimpleHandler godoc
// @Summary      Get quiz questions (simplified)
// @Description  Get list of questions with options in simplified format
// @Tags         quizzes
// @Accept       json
// @Produce      json
// @Param        quiz_id  path      string  true  "Quiz ID (UUID)"
// @Success      200      {array}   simpleQuestion
// @Failure      400      {object}  errorResponse  "Invalid quiz ID"
// @Failure      404      {object}  errorResponse  "Quiz not found"
// @Failure      500      {object}  errorResponse
// @Router       /api/quizzes/{quiz_id}/questions [get]
func (a *App) getQuizQuestionsSimpleHandler(w http.ResponseWriter, r *http.Request, quizID string) {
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
		writeJSON(w, http.StatusInternalServerError, errorResponse{Error: "query questions failed"})
		return
	}

	simplified := make([]simpleQuestion, 0, len(questions))
	for i, q := range questions {
		qID := i + 1
		if q.OrderIndex >= 0 {
			qID = q.OrderIndex + 1
		}

		qText := ""
		if q.Title != nil {
			qText = strings.TrimSpace(*q.Title)
		}
		if qText == "" {
			qText = q.QuestionKey
		}

		item := simpleQuestion{
			ID:       qID,
			Question: qText,
			Options:  make([]simpleOption, 0, len(q.Answers)),
		}

		for j, ans := range q.Answers {
			optID := j + 1
			if ans.OrderIndex >= 0 {
				optID = ans.OrderIndex + 1
			}

			text := ""
			if ans.Text != nil {
				text = strings.TrimSpace(*ans.Text)
			}

			isCorrect := false
			if ans.IsCorrect != nil {
				isCorrect = *ans.IsCorrect
			}

			item.Options = append(item.Options, simpleOption{
				ID:        optID,
				Text:      text,
				IsCorrect: isCorrect,
			})
		}

		simplified = append(simplified, item)
	}

	writeJSON(w, http.StatusOK, simplified)
}

func (a *App) fetchQuestionsAndAnswers(ctx context.Context, quizID string) ([]question, error) {
	qRows, err := a.db.QueryContext(ctx, `
        SELECT id, question_key, order_index, title, question_type, format, multiselect, reveal_title, reveal_description, settings_json
        FROM quiz_questions
        WHERE quiz_id = ?
        ORDER BY order_index ASC
    `, quizID)
	if err != nil {
		return nil, err
	}
	defer qRows.Close()

	questions := []question{}
	questionMap := map[string]int{}

	for qRows.Next() {
		var (
			q                 question
			title             sql.NullString
			questionType      sql.NullString
			format            sql.NullString
			revealTitle       sql.NullString
			revealDescription sql.NullString
			multiselect       bool
			settingsJSON      []byte
		)

		if err := qRows.Scan(
			&q.ID,
			&q.QuestionKey,
			&q.OrderIndex,
			&title,
			&questionType,
			&format,
			&multiselect,
			&revealTitle,
			&revealDescription,
			&settingsJSON,
		); err != nil {
			return nil, err
		}

		q.Title = nullStringPtr(title)
		q.QuestionType = nullStringPtr(questionType)
		q.Format = nullStringPtr(format)
		q.Multiselect = multiselect
		q.RevealTitle = nullStringPtr(revealTitle)
		q.RevealDescription = nullStringPtr(revealDescription)
		q.Settings = rawJSON(settingsJSON)
		q.Answers = []answer{}

		questionMap[q.ID] = len(questions)
		questions = append(questions, q)
	}

	if err := qRows.Err(); err != nil {
		return nil, err
	}

	aRows, err := a.db.QueryContext(ctx, `
        SELECT id, question_id, answer_key, order_index, text, points, is_correct, votes, tile_text, settings_json
        FROM quiz_answers
        WHERE quiz_id = ?
        ORDER BY question_id ASC, order_index ASC
    `, quizID)
	if err != nil {
		return nil, err
	}
	defer aRows.Close()

	for aRows.Next() {
		var (
			ans          answer
			text         sql.NullString
			points       sql.NullFloat64
			isCorrect    sql.NullBool
			votes        sql.NullInt64
			tileText     sql.NullString
			settingsJSON []byte
		)

		if err := aRows.Scan(
			&ans.ID,
			&ans.QuestionID,
			&ans.AnswerKey,
			&ans.OrderIndex,
			&text,
			&points,
			&isCorrect,
			&votes,
			&tileText,
			&settingsJSON,
		); err != nil {
			return nil, err
		}

		ans.Text = nullStringPtr(text)
		ans.Points = nullFloat64Ptr(points)
		ans.IsCorrect = nullBoolPtr(isCorrect)
		ans.Votes = nullInt64Ptr(votes)
		ans.TileText = nullStringPtr(tileText)
		ans.Settings = rawJSON(settingsJSON)

		idx, ok := questionMap[ans.QuestionID]
		if ok {
			questions[idx].Answers = append(questions[idx].Answers, ans)
		}
	}

	if err := aRows.Err(); err != nil {
		return nil, err
	}

	return questions, nil
}



