// A standalone ARM64 Linux HTTP server. The URL allowlist keeps the
// Go executable and the other services' sources out of the web root.
package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"runtime"
	"time"
)

func respond(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" && r.Method != "HEAD" {
		http.Error(w, "read only", http.StatusMethodNotAllowed)
		return
	}
	switch r.URL.Path {
	case "/static/status":
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"platform": runtime.GOOS, "arch": runtime.GOARCH, "go": runtime.Version()})
	case "/static/board.js":
		http.ServeFile(w, r, "static/board.js")
	case "/static/board.css":
		http.ServeFile(w, r, "static/board.css")
	case "/static/sample.txt":
		http.ServeFile(w, r, "static/sample.txt")
	default:
		http.NotFound(w, r)
	}
}

func main() {
	server := &http.Server{
		Addr:              "127.0.0.1:" + os.Getenv("PORT"),
		Handler:           http.HandlerFunc(respond),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	log.Fatal(server.ListenAndServe())
}
