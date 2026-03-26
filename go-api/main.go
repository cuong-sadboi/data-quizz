package main

import (
	"errors"
	"log"
	"net/http"
	"time"

	"extention-crawl-data/go-api/handlers"
)

func main() {
	cfg := handlers.LoadConfig()

	db, err := handlers.OpenDB(cfg)
	if err != nil {
		log.Fatalf("cannot connect database: %v", err)
	}
	defer db.Close()

	a := handlers.NewApp(db)

	mux := http.NewServeMux()
	mux.HandleFunc("/health", a.HealthCheck)
	mux.HandleFunc("/api/stats", a.GetStats)
	mux.HandleFunc("/api/quiz-types", a.ListQuizTypes)
	mux.HandleFunc("/api/quizzes", a.ListQuizzes)
	mux.HandleFunc("/api/quizzes/", a.GetQuizDetail)
	mux.HandleFunc("/swagger/", a.ServeSwagger)

	server := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handlers.WrapJSONHeaders(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("API listening on %s", cfg.Addr)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server stopped: %v", err)
	}
}
