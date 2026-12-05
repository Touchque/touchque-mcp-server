'use strict';

const express = require('express');
const { runGuard, guardResponse, GUARD_HEADERS } = require('@touchque/node');
const accounts = require('./accounts');

function createApp() {
  const app = express();
  app.use(express.json());

  // Session: a bearer token issued by POST /login.
  const sessions = new Map();
  function requireUser(req, res, next) {
    const token = (req.get('authorization') || '').replace(/^Bearer /, '');
    const email = sessions.get(token);
    if (!email) return res.status(401).json({ error: 'not signed in' });
    req.user = { email };
    next();
  }

  app.post('/login', (req, res) => {
    const { email, password } = req.body || {};
    if (!accounts.checkPassword(email, password)) return res.status(401).json({ error: 'wrong email or password' });
    const token = accounts.newToken();
    sessions.set(token, email);
    res.json({ token });
  });

  app.get('/balance', requireUser, (req, res) => {
    res.json({ balance: accounts.balanceOf(req.user.email) });
  });

  app.post('/transfer', requireUser, async (req, res, next) => {
    const amount = Number(req.body && req.body.amount);
    const to = req.body && req.body.to;
    if (!Number.isInteger(amount) || amount <= 0) return res.status(400).json({ error: 'amount must be a positive whole number' });
    if (!to || !accounts.exists(to)) return res.status(400).json({ error: 'unknown recipient' });
    if (amount > accounts.balanceOf(req.user.email)) return res.status(400).json({ error: 'insufficient funds' });

    // The user approves this exact transfer on their phone (Touchque) before any money moves.
    try {
      const result = await runGuard(null, {
        user: req.user.email,
        action: 'SEND_MONEY',
        details: { Amount: String(amount), To: to },
        ip: req.ip,
        userAgent: req.get('user-agent'),
        token: req.get(GUARD_HEADERS.token),
      });
      if (!result.approved) {
        const { status, headers, body } = await guardResponse(result, { errorBody: (r) => ({ error: r.message }) });
        return res.status(status).set(headers).json(body);
      }
    } catch (err) {
      return next(err);
    }
    // The balance may have changed while the approval was pending.
    if (amount > accounts.balanceOf(req.user.email)) return res.status(400).json({ error: 'insufficient funds' });
    accounts.move(req.user.email, to, amount);
    res.json({ ok: true, balance: accounts.balanceOf(req.user.email) });
  });

  return app;
}

module.exports = { createApp };
