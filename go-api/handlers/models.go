package handlers

import (
	"encoding/json"
	"time"
)

type quizListItem struct {
	ID          string     `json:"id"`
	ExternalID  *string    `json:"external_id,omitempty"`
	URL         *string    `json:"url,omitempty"`
	QuizType    string     `json:"quiz_type"`
	QuizSubtype *string    `json:"quiz_subtype,omitempty"`
	Title       *string    `json:"title,omitempty"`
	Description *string    `json:"description,omitempty"`
	CapturedAt  *time.Time `json:"captured_at,omitempty"`
}

type answer struct {
	ID        string          `json:"id"`
	QuestionID string         `json:"question_id"`
	AnswerKey string          `json:"answer_key"`
	OrderIndex int            `json:"order_index"`
	Text      *string         `json:"text,omitempty"`
	Points    *float64        `json:"points,omitempty"`
	IsCorrect *bool           `json:"is_correct,omitempty"`
	Votes     *int64          `json:"votes,omitempty"`
	TileText  *string         `json:"tile_text,omitempty"`
	Settings  json.RawMessage `json:"settings_json,omitempty"`
}

type question struct {
	ID                string          `json:"id"`
	QuestionKey       string          `json:"question_key"`
	OrderIndex        int             `json:"order_index"`
	Title             *string         `json:"title,omitempty"`
	QuestionType      *string         `json:"question_type,omitempty"`
	Format            *string         `json:"format,omitempty"`
	Multiselect       bool            `json:"multiselect"`
	RevealTitle       *string         `json:"reveal_title,omitempty"`
	RevealDescription *string         `json:"reveal_description,omitempty"`
	Settings          json.RawMessage `json:"settings_json,omitempty"`
	Answers           []answer        `json:"answers"`
}

type result struct {
	ID            string          `json:"id"`
	ResultKey     string          `json:"result_key"`
	OrderIndex    int             `json:"order_index"`
	Title         *string         `json:"title,omitempty"`
	Description   *string         `json:"description,omitempty"`
	ScoreMin      *float64        `json:"score_min,omitempty"`
	ScoreMax      *float64        `json:"score_max,omitempty"`
	ScoreRequired *float64        `json:"score_required,omitempty"`
	Extra         json.RawMessage `json:"extra_json,omitempty"`
}

type quizDetail struct {
	ID          string          `json:"id"`
	ExternalID  *string         `json:"external_id,omitempty"`
	URL         *string         `json:"url,omitempty"`
	QuizType    string          `json:"quiz_type"`
	QuizSubtype *string         `json:"quiz_subtype,omitempty"`
	Title       *string         `json:"title,omitempty"`
	Description *string         `json:"description,omitempty"`
	Settings    json.RawMessage `json:"settings_json,omitempty"`
	CapturedAt  *time.Time      `json:"captured_at,omitempty"`
	Questions   []question      `json:"questions"`
	Results     []result        `json:"results"`
}

type simpleQuestion struct {
	ID       int            `json:"id"`
	Question string         `json:"question"`
	Options  []simpleOption `json:"options"`
}

type simpleOption struct {
	ID        int    `json:"id"`
	Text      string `json:"text"`
	IsCorrect bool   `json:"isCorrect"`
}

type simpleResult struct {
	ID          int    `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
}

type simpleAnswer struct {
	ID         int    `json:"id"`
	QuestionID int    `json:"question_id"`
	Question   string `json:"question"`
	Text       string `json:"text"`
	IsCorrect  bool   `json:"isCorrect"`
}

type quizTypeCount struct {
	Type  string `json:"type"`
	Count int64  `json:"count"`
}

type apiStats struct {
	QuizzesCount   int64 `json:"quizzes_count"`
	QuestionsCount int64 `json:"questions_count"`
	AnswersCount   int64 `json:"answers_count"`
	ResultsCount   int64 `json:"results_count"`
}

type errorResponse struct {
	Error string `json:"error"`
}
