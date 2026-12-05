package main

import (
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/Touchque/touchque-go/v6/touchque"
)

type store struct {
	mu       sync.Mutex
	balances map[string]int
	tokens   map[string]string
}

func newStore() *store {
	return &store{
		balances: map[string]int{"ada@example.com": 500},
		tokens:   map[string]string{"ada-token": "ada@example.com"},
	}
}

type server struct {
	st  *store
	mux *http.ServeMux
}

func newServer(st *store) *server {
	s := &server{st: st, mux: http.NewServeMux()}
	s.mux.HandleFunc("GET /balance", s.balance)
	s.mux.HandleFunc("POST /withdraw", s.withdraw)
	return s
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) }

func (s *server) user(r *http.Request) string {
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	s.st.mu.Lock()
	defer s.st.mu.Unlock()
	return s.st.tokens[token]
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *server) balance(w http.ResponseWriter, r *http.Request) {
	email := s.user(r)
	if email == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not signed in"})
		return
	}
	s.st.mu.Lock()
	defer s.st.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]int{"balance": s.st.balances[email]})
}

func (s *server) withdraw(w http.ResponseWriter, r *http.Request) {
	email := s.user(r)
	if email == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not signed in"})
		return
	}
	var body struct {
		Amount int `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Amount <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "amount must be a positive whole number"})
		return
	}
	s.st.mu.Lock()
	enough := body.Amount <= s.st.balances[email]
	s.st.mu.Unlock()
	if !enough {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "insufficient funds"})
		return
	}
	res := touchque.RunGuard(r.Context(), nil, touchque.GuardInput{
		User:      email,
		Action:    "WITHDRAW",
		Details:   []touchque.LoginDetail{{Label: "Amount", Value: strconv.Itoa(body.Amount)}},
		IP:        clientIP(r),
		UserAgent: r.UserAgent(),
		Token:     r.Header.Get(touchque.GuardTokenHeader),
		Offline:   r.Header.Get(touchque.GuardOfflineHeader) == "1",
		Code:      r.Header.Get(touchque.GuardCodeHeader),
		CodeType:  r.Header.Get(touchque.GuardCodeTypeHeader),
	})
	if res.Approved == nil {
		touchque.WriteGuardResult(w, res, func(f touchque.GuardRefusal) any {
			return map[string]string{"error": f.Message}
		})
		return
	}
	s.st.mu.Lock()
	defer s.st.mu.Unlock()
	if body.Amount > s.st.balances[email] {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "insufficient funds"})
		return
	}
	s.st.balances[email] -= body.Amount
	writeJSON(w, http.StatusOK, map[string]int{"balance": s.st.balances[email]})
}

// clientIP is the host part of r.RemoteAddr. Behind a reverse proxy, use the
// address the proxy saw instead.
func clientIP(r *http.Request) string {
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}
