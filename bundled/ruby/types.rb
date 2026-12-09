# Touchque Ruby SDK — bundled type/API reference for AI assistants.
# Concatenation of touchque-ruby/lib/touchque/{client.rb,errors.rb,flow.rb,approvals.rb,resources/login.rb,
# rails/guard.rb,rack/relay.rb} plus the public part of relay.rb (RelayHandler).
# Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.

# frozen_string_literal: true

module Touchque
  DEFAULT_BASE_URL = "https://api.touchque.com"

  # The Touchque client. Every call is signed with your API secret, so it belongs on
  # your server; browser pieces relay through it.
  #
  #   # TQ_API_KEY=tq_...  TQ_API_SECRET=...
  #   tq = Touchque::Client.new
  #   step = tq.start("SEND_MONEY", "jane@acme.com", details: { "Amount" => "250 EUR" })
  #
  # Thread-safe: create one and reuse it (in Rails, Touchque.client).
  class Client
    # @api private: the ConfigError message for a missing key or secret.
    MISSING_KEYS = "Set TQ_API_KEY and TQ_API_SECRET (or pass api_key: and api_secret:)."

    attr_reader :auth, :login, :webauthn, :webhook, :offline, :action_types, :actions, :risk, :recovery,
                :assist, :agents, :identity, :mobile, :qr_pairings, :safe_guard

    # Anything left nil falls back to the environment: TQ_API_KEY, TQ_API_SECRET and
    # TQ_API_URL (default https://api.touchque.com). +timeout+ is seconds per request.
    # +request_id+: a callable returning your own request id for the current call, sent as
    # X-Request-Id (1-64 of A-Z a-z 0-9 . _ -); called once per API request. When it is nil,
    # returns nil or returns an invalid id, the SDK sends "rq_" and 16 random characters.
    def initialize(api_key: nil, api_secret: nil, base_url: nil, timeout: 10, request_id: nil)
      api_key ||= ENV.fetch("TQ_API_KEY", nil)
      api_secret ||= ENV.fetch("TQ_API_SECRET", nil)
      base_url ||= ENV["TQ_API_URL"].to_s.empty? ? DEFAULT_BASE_URL : ENV.fetch("TQ_API_URL")
      raise ConfigError, MISSING_KEYS if api_key.to_s.empty? || api_secret.to_s.empty?
      raise ConfigError, "api_key must start with \"tq_\". Did you accidentally swap api_key and api_secret?" unless api_key.start_with?("tq_")

      Util.assert_safe_url!(base_url, "base_url")
      @http = transport(api_key: api_key, api_secret: api_secret, base_url: base_url.chomp("/"), timeout: timeout,
                            request_id: request_id)
      @auth = Resources::Auth.new(@http)
      @login = Resources::Login.new(@http)
      @webauthn = Resources::WebAuthn.new(@http)
      @webhook = Resources::Webhook.new(api_secret)
      @offline = Resources::Offline.new(@http)
      @action_types = Resources::ActionTypes.new(@http)
      @actions = Resources::Actions.new(@http)
      @risk = Resources::Risk.new(@http)
      @recovery = Resources::Recovery.new(@http)
      @assist = Resources::Assist.new(@http)
      @agents = Resources::Agents.new(@http)
      @identity = Resources::Identity.new(@http)
      @mobile = Resources::Mobile.new(@http)
      @qr_pairings = Resources::QrPairings.new(@http)
      @safe_guard = Resources::SafeGuard.new(@http)
    end

    # @api private: signs the guard tokens.
    def api_secret
      @http.api_secret
    end

    # Starts an approval and returns at once: show the step in your UI. "waiting" with
    # "number": show the number, the user picks it on the phone. "enroll": show
    # step["enroll"]["qrCodeDataUrl"] so the user links the Touchque app first.
    # +ip+, +user_agent+: the browser's, for the push and for a linking QR (the phone shows
    # where the QR was asked for). +browser_proof+ (silent sign-ins): the X-Touchque-Browser
    # header, passed through. +device_risk_request_id+ (the page's Device risk identification
    # as it came), +parent_correlation_id+ (the silent check this push follows) and
    # +passkey_capable+: as login.request takes them.
    def start(action, user, details: nil, reference_id: nil, ip: nil, user_agent: nil, browser_proof: nil, context: nil,
              device_risk_request_id: nil, parent_correlation_id: nil, passkey_capable: false)
      Steps.start(self, action, user, details: details, reference_id: reference_id, ip: ip, user_agent: user_agent,
                                      browser_proof: browser_proof, context: context, device_risk_request_id: device_risk_request_id,
                                      parent_correlation_id: parent_correlation_id, passkey_capable: passkey_capable)
    end

    # Where a started approval is now: waiting, approved, rejected, expired...
    def check(request_id)
      Steps.check(self, request_id)
    end

    # Uses an approved request exactly once, after checking it is for this user, action
    # and transaction. Call it right before doing the protected thing.
    def complete(request_id, user, action, details: nil, reference_id: nil)
      Steps.complete(self, request_id, user, action, details: details, reference_id: reference_id)
    end

    # Runs the block only after the user approved on the phone (a push and the wait of
    # login.verify).
    def protect(user, type: "LOGIN", **options)
      login.verify(user, type: type, **options)
      yield
    end

    private

    # What every resource calls the API through (Touchque::Testing::FakeTouchque answers in memory).
    def transport(**options)
      HTTP.new(**options)
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/errors.rb — the exceptions
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  # Base class of every error the SDK raises.
  class Error < StandardError; end

  # Touchque answered with an error (status 400 or more). +status+ is the HTTP
  # status, +code+ the machine-readable code (+device_not_linked+,
  # +unknown_action+, +already_used+...) and +data+ the decoded JSON body.
  class APIError < Error
    attr_reader :status, :data

    def initialize(status, data = nil, message = nil)
      @status = status
      @data = data.is_a?(Hash) ? data : {}
      super(message || @data["message"] || @data["error"] || "Touchque API error: HTTP #{status}")
    end

    # Machine-readable error code, e.g. "device_not_linked" (see ErrorCodes).
    def code
      @data["code"]
    end

    # The API's +error+ field.
    def error
      @data["error"]
    end

    # The request field a 400 +invalid_request+ names (e.g. "category"), or nil.
    def field
      @data["field"].is_a?(String) ? @data["field"] : nil
    end

    # Why a request was refused (offline codes, blocked requests). With code passkey_required or
    # blocked: what lies behind it ("action": one of your Touchque Actions, "risk"...).
    def reason
      @data["reason"].is_a?(String) ? @data["reason"] : nil
    end

    # Offline sign: wrong codes left before the challenge locks.
    def attempts_left
      @data["attemptsLeft"]
    end

    # Seconds to wait before retrying (429 / 423, 503 risk_unavailable).
    def retry_after
      @data["retryAfter"]
    end

    # Whether the same call can succeed when tried again later (RiskUnavailableError).
    def retryable?
      false
    end

    # The code to show the user ("Tell support: 7K2-P9Q-XMB"): a refusal's "Why?" case
    # code (+K7P-2QX+), or a 5xx answer's error code (9 characters, XXX-XXX-XXX); your team
    # opens it in the dashboard. nil when the answer has none.
    def case_code
      @data["caseCode"].is_a?(String) ? @data["caseCode"] : nil
    end

    # The call's X-Request-Id (Touchque's answer header, else the body's, else the one
    # sent): log it; your team can search it in the dashboard.
    attr_reader :request_id

    # @api private: sets the call's X-Request-Id; returns self.
    def with_request_id(request_id)
      @request_id = request_id
      self
    end

    # Where to send the person instead (help desk: +never_locked_out+).
    def route
      @data["route"]
    end

    # The error for an answer: RiskUnavailableError for risk_unavailable, a FeatureError
    # subclass for the three feature codes, else APIError.
    def self.for(status, data = nil, message = nil)
      if data.is_a?(Hash) && [data["code"], data["error"]].include?(ErrorCodes::RISK_UNAVAILABLE)
        return RiskUnavailableError.new(status, data, message)
      end

      klass = data.is_a?(Hash) ? FeatureError::BY_ERROR[data["error"]] : nil
      (klass || APIError).new(status, data, message)
    end
  end

  # +code+ values of refusals a risk-aware integration branches on (APIError#code, and the
  # "reason" of an offline code that was not approved). Others exist: treat a code you do not
  # know as a refusal. New codes are added in minor versions.
  module ErrorCodes
    # 503: Touchque's risk check could not answer and your workspace's setting for that
    # (riskCheckUnavailable) refuses this sign-in. Retryable: RiskUnavailableError.
    RISK_UNAVAILABLE = "risk_unavailable"
    # 403: your workspace accepts only a phone that proved it runs the genuine app (attestation) here.
    PHONE_NOT_ATTESTED = "phone_not_attested"
    # 403: only a passkey may approve this; reason "action" (one of your Touchque Actions) or "risk" (the risk check).
    PASSKEY_REQUIRED = "passkey_required"
    # 403: refused; reason says by what: "action" (one of your Touchque Actions), "risk", "geo_policy", "access_policy", "provisional"...
    BLOCKED = "blocked"
    # 400: requestedBy is for Touchque's own platform only; the SDKs never send it.
    REQUESTED_BY_NOT_ALLOWED = "requested_by_not_allowed"
  end

  # Touchque's risk check could not answer and your workspace's "When the risk check cannot
  # answer" setting (riskCheckUnavailable: refuse, or refuse for critical actions) refuses this
  # sign-in (HTTP 503 risk_unavailable). Nothing was sent to the phone. Retryable: try again after
  # +retry_after+ seconds; show +case_code+ if it keeps happening. An APIError, so existing
  # +rescue+ blocks still catch it.
  class RiskUnavailableError < APIError
    # Seconds to wait before trying again (the API's retryAfter, else 30).
    def retry_after
      wait = @data["retryAfter"]
      (wait.is_a?(Integer) || wait.is_a?(Float)) && wait.finite? && wait.positive? ? wait : 30
    end

    # Always true: the same call can succeed once the risk check answers again.
    def retryable?
      true
    end
  end

  # The organization behind your workspace cannot use this feature here (HTTP
  # 403). +feature_reason+:
  # - +:not_in_plan+: not in its plan (+feature_not_in_plan+); an owner or admin
  #   adds it in the Touchque dashboard;
  # - +:read_only+: being turned off (+feature_read_only+); reads still work for
  #   14 days, changes are refused;
  # - +:off+: switched off on this Touchque deployment (+feature_off+).
  # +feature+ is the catalog id (+device_risk+, +ai_agents+, +mobile_sdk+,
  # +ciam+...). An APIError, so existing +rescue+ blocks still catch it; rescue
  # one of the three subclasses to tell them apart.
  class FeatureError < APIError
    REASON = nil

    # The catalog id of the feature, or nil.
    def feature
      @data["feature"].is_a?(String) ? @data["feature"] : nil
    end

    # +:not_in_plan+, +:read_only+ or +:off+.
    def feature_reason
      self.class::REASON
    end
  end

  # +feature_not_in_plan+: the feature is not in the organization's plan.
  class FeatureNotInPlanError < FeatureError
    REASON = :not_in_plan
  end

  # +feature_read_only+: the feature is being turned off; reads work, changes are refused.
  class FeatureReadOnlyError < FeatureError
    REASON = :read_only
  end

  # +feature_off+: the feature is switched off on this Touchque deployment.
  class FeatureOffError < FeatureError
    REASON = :off
  end

  FeatureError::BY_ERROR = {
    "feature_not_in_plan" => FeatureNotInPlanError,
    "feature_read_only" => FeatureReadOnlyError,
    "feature_off" => FeatureOffError,
  }.freeze

  # The request never reached Touchque (DNS, connection refused, timeout). Unlike
  # APIError, generally safe to retry.
  class NetworkError < Error
    # The X-Request-Id the SDK sent, when the request got that far: log it.
    attr_reader :request_id

    def initialize(message, request_id: nil)
      @request_id = request_id
      super("Touchque: network request failed: #{message}")
    end
  end

  # The user did not answer in time, or the request expired.
  class TimeoutError < Error
    attr_reader :request_id

    def initialize(message, request_id = nil)
      @request_id = request_id
      super(message)
    end
  end

  # The user rejected the request on their phone.
  class RejectedError < Error
    attr_reader :request_id

    def initialize(request_id)
      @request_id = request_id
      super("Touchque: request '#{request_id}' was rejected by the user.")
    end
  end

  # A webhook is not from Touchque, was changed, or is too old.
  class WebhookSignatureError < Error
    def initialize(message)
      super("Touchque: webhook rejected: #{message}")
    end
  end

  # A correctly signed webhook with this +jti+ was already accepted. Usually a
  # Touchque retry of a delivery you processed: answer 200 so it stops, but do not
  # run your side effects again. A WebhookSignatureError, so existing rescues
  # still reject it.
  class WebhookReplayError < WebhookSignatureError
    attr_reader :jti

    def initialize(jti)
      @jti = jti
      super("this webhook (jti) was already accepted")
    end
  end

  # Missing or invalid configuration, an undefined action type, or a wrong argument.
  class ConfigError < Error
    def initialize(message)
      super("Touchque config error: #{message}")
    end
  end

  # This request must be approved with a passkey. +reason+ is "policy" when a
  # phishing-resistant policy requires it (no push was sent), or "step_up" when
  # the user tapped Approve during a call (Vishing Shield) and the request, still
  # open, now waits for a passkey in the browser.
  class PasskeyRequiredError < Error
    attr_reader :request_id, :reason

    def initialize(request_id, reason = "policy")
      @request_id = request_id
      @reason = reason
      super(if reason == "step_up"
              "Touchque: request '#{request_id}' must now be approved with a passkey: the user approved on the phone during a call."
            else
              "Touchque: request '#{request_id}' must be approved with a passkey (phishing-resistant policy); no push was sent."
            end)
    end
  end

  # An AI agent's approval ended without a usable approval: +status+ is rejected,
  # blocked, revoked, expired, stale (approved too long ago) or redeemed (already used).
  class ApprovalError < Error
    attr_reader :approval_id, :status, :reason

    def initialize(approval_id, status, reason = nil)
      @approval_id = approval_id
      @status = status
      @reason = reason
      super("Touchque: approval '#{approval_id}' is #{status}#{reason ? " (#{reason})" : ""}.")
    end
  end

  # An approval does not say what you are about to execute (another person,
  # action type, amount, recipient...), or it is not a valid token from Touchque.
  # Do not execute.
  class ApprovalMismatchError < Error
    def initialize(message)
      super("Touchque: #{message}")
    end
  end

  # McpAuth refused a request: answer with +status+ (401, 403) and the
  # WWW-Authenticate header in +www_authenticate+. +error+ is missing_token,
  # invalid_token, invalid_dpop_proof or insufficient_scope.
  class McpAuthError < Error
    attr_reader :status, :error, :www_authenticate

    def initialize(status, error, message, www_authenticate)
      @status = status
      @error = error
      @www_authenticate = www_authenticate
      super(message)
    end
  end

  # A Touchque Login sign-in or token check failed; +error_code+ is machine-readable.
  class HostedLoginError < Error
    attr_reader :error_code, :description, :status

    def initialize(error_code, description = nil, status = nil)
      @error_code = error_code
      @description = description
      @status = status
      super(description ? "#{error_code}: #{description}" : error_code)
    end
  end

  # A My Account API call failed; step_up? means the sign-in is too old for it (RFC 9470).
  class MyAccountError < Error
    attr_reader :error_code, :status, :description, :max_age

    def initialize(error_code, status, description = nil, max_age = nil)
      @error_code = error_code
      @status = status
      @description = description
      @max_age = max_age
      super(description ? "#{error_code}: #{description}" : error_code)
    end

    # True when the person must sign in again (authorization_url with max_age: 0) before this change.
    def step_up?
      error_code == "insufficient_user_authentication"
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/flow.rb — the headless step-up flow and Touchque::Guard.run
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  # The headless step-up flow shared by every integration: start → show the step in
  # YOUR UI → check → complete exactly once. A "step" is a plain Hash, safe to send to
  # the browser as JSON: state (waiting | approved | rejected | expired | enroll |
  # passkey_required | offline | blocked | frozen | rate_limited) and whatever the user
  # has to see (the matching number, the enrollment QR, the offline QR). No secrets.
  module Steps
    STATE_MAP = { "PENDING" => "waiting", "CONFIRMED" => "approved", "REJECTED" => "rejected", "EXPIRED" => "expired" }.freeze

    module_function

    # Starts an approval for +action+; never waits. A user with no phone linked gets the
    # linking QR ("enroll"); with enroll: false, {"state" => "enroll", "reason" => "enrollment_off"}.
    # +ip+ and +user_agent+ (the browser's) go with the push and with a linking QR.
    # device_risk_request_id: the page's Device risk identification as it came (touchque_request_id
    # or X-Touchque-Device), sent whenever it is a String ("" says the page should have carried one
    # and did not), cut to 64 characters. parent_correlation_id: the silent check (or passkey
    # step-up) this push follows. passkey_capable: your page can run the passkey step for it.
    # Raises RiskUnavailableError (retryable?, retry_after, case_code) when the risk check gave no
    # verdict and the workspace refuses then; the guards answer it as 503 unavailable with retryAfter.
    def start(client, action, user, details: nil, reference_id: nil, ip: nil, user_agent: nil, enroll: true, browser_proof: nil, context: nil,
              device_risk_request_id: nil, parent_correlation_id: nil, passkey_capable: false)
      raise ConfigError, "start() needs the user id" if user.to_s.empty?

      norm = Details.normalize(details)
      norm = nil if norm.empty?
      begin
        res = client.login.request(user, type: action, reference_id: reference_id, client_ip: ip, user_agent: user_agent,
                                         details: norm, browser_proof: browser_proof, context: context,
                                         device_risk_request_id: device_risk_request_id, parent_correlation_id: parent_correlation_id,
                                         passkey_capable: passkey_capable == true)
        canary = res.dig("canary", "url").is_a?(String) ? { "url" => res.dig("canary", "url") } : nil
        if res["requiresPasskey"]
          step = { "state" => "passkey_required", "requestId" => res["requestId"], "expiresAt" => res["expiresAt"], "details" => norm }.merge(why(res))
          step["canary"] = canary if canary
          return step
        end
        step = { "state" => "waiting", "requestId" => res["requestId"], "number" => res["challengeCode"],
                 "expiresAt" => res["expiresAt"], "details" => norm }.merge(why(res))
        # Only when the workspace collects behavioural signals.
        step["telemetryToken"] = res["telemetryToken"] if res["telemetryToken"] && !res["telemetryToken"].empty?
        # Mirror Alarm: the page showing this first step loads the canary.
        step["canary"] = canary if canary
        step
      rescue APIError => e
        code = e.code || e.error
        why = e.case_code ? { "caseCode" => e.case_code } : {}
        if e.status == 404 && (code == "device_not_linked" || e.message.downcase.include?("linked device"))
          # No phone, and this guard may not show the linking QR: final, a page stops polling.
          return enroll ? enroll_step(client, user, ip: ip, user_agent: user_agent) : { "state" => "enroll", "reason" => "enrollment_off" }
        end
        return { "state" => "frozen", "retryAfter" => e.retry_after }.merge(why) if e.status == 423
        return { "state" => "rate_limited", "retryAfter" => e.retry_after }.merge(why) if e.status == 429
        if e.status == 400 && (code == "unknown_action" || e.message.downcase.include?("invalid action type"))
          raise ConfigError, "Unknown action \"#{action}\". Create it once with client.action_types.define(\"#{action}\") or in the dashboard (Action Types)."
        end
        if e.status == 403
          reason = (code == "blocked" ? e.reason : nil) ||
                   (code == "passkey_not_registered" || e.error == "phishing_resistant_required" ? "passkey_not_registered" : nil) ||
                   (code == "action_disabled" ? "action_disabled" : nil) || code || "blocked"
          return { "state" => "blocked", "reason" => reason }.merge(why)
        end
        raise
      end
    end

    # First-time linking. Never unlinks a phone: a secret is only re-issued when the
    # account is confirmed NOT linked. +ip+ and +user_agent+: the browser asking for the QR,
    # as the login request sends them (the phone shows where the QR was asked for).
    def enroll_step(client, user, ip: nil, user_agent: nil)
      # Only what there is, so an auth stub taking the user alone still works without them.
      browser = { client_ip: ip, user_agent: user_agent }.compact
      enroll_qr(client.auth.generate_secret(user, **browser))
    rescue APIError => e
      raise unless e.status == 409

      current = begin
        client.auth.get_user(user)
      rescue APIError
        nil
      end
      return { "state" => "enroll", "reason" => "already_linked" } if current && (current["used"] || current["deviceId"])

      enroll_qr(client.auth.reset_secret(user, **browser))
    end

    # The enroll step for a new linking QR. "expiresAt" is when the QR stops working: the
    # API's expiresAt when it is an ISO 8601 date-time, else now + its ttlMs, else none.
    def enroll_qr(res)
      enroll = res.slice("qrCodeDataUrl", "recoveryCodes")
      if iso_ms(res["expiresAt"])
        enroll["expiresAt"] = res["expiresAt"]
      elsif res["ttlMs"].is_a?(Numeric) && res["ttlMs"].positive?
        enroll["expiresAt"] = iso_of(Util.now_ms + res["ttlMs"].to_i)
      end
      { "state" => "enroll", "enroll" => enroll }
    end

    ISO_8601 = /\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})\z/i

    # @api private: milliseconds since the epoch of an ISO 8601 date-time with a zone
    # ("2026-11-12T10:05:00.000Z"), or nil.
    def iso_ms(value)
      return nil unless value.is_a?(String) && value.match?(ISO_8601)

      require "time"
      time = Time.iso8601(value)
      time.to_i * 1000 + time.usec / 1000
    rescue ArgumentError
      nil
    end

    # @api private: milliseconds since the epoch as ISO 8601 in UTC, like JavaScript's toISOString().
    def iso_of(ms)
      Time.at(ms / 1000, ms % 1000, :millisecond).utc.strftime("%Y-%m-%dT%H:%M:%S.%LZ")
    end

    # "Why?": the case code and plain reasons of a login request's answer, for its step.
    def why(res)
      out = {}
      out["caseCode"] = res["caseCode"] if res["caseCode"].is_a?(String) && !res["caseCode"].empty?
      reasons = (res["reasons"].is_a?(Array) ? res["reasons"] : []).filter_map do |r|
        { "code" => r["code"], "text" => r["text"].is_a?(String) ? r["text"] : "" } if r.is_a?(Hash) && r["code"].is_a?(String)
      end
      out["reasons"] = reasons unless reasons.empty?
      out
    end

    # Where a started approval is now. While it waits (waiting, passkey_required) the step has
    # the request's live "expiresAt" when Touchque sends it: a switch to a passkey during a call
    # extends it.
    def check(client, request_id)
      s = client.login.status(request_id)
      state = s["status"] == "PENDING" && s["requiresPasskey"] ? "passkey_required" : STATE_MAP.fetch(s["status"], "waiting")
      step = { "state" => state, "requestId" => request_id }
      step["assurance"] = s["assurance"] if state == "approved" && s["assurance"]
      step["expiresAt"] = s["expiresAt"] if %w[waiting passkey_required].include?(state) && iso_ms(s["expiresAt"])
      step
    end

    # Uses an approved request exactly once and checks it is for THIS user, action and
    # transaction. ApprovalMismatchError when it is for something else.
    def complete(client, request_id, user, action, details: nil, reference_id: nil)
      res = client.login.consume(request_id)
      same_user = res["externalUsername"].to_s.downcase == user.to_s.downcase
      same_details = Details.digest(details) == Details.digest(res["details"])
      # No reference and an empty one are the same: the API answers null for both.
      same_ref = (res["referenceId"].to_s.empty? ? nil : res["referenceId"]) == (reference_id.to_s.empty? ? nil : reference_id)
      if !same_user || res["type"] != action || !same_details || !same_ref
        raise ApprovalMismatchError, "this approval is for a different user, action or transaction."
      end

      approval = {
        "requestId" => request_id, "user" => res["externalUsername"], "action" => res["type"],
        "assurance" => res["assurance"], "confirmedVia" => res["confirmedVia"], "approvalProof" => res["approvalProof"]
      }
      if res.key?("provisional")
        # Vishing Shield: approved during a call. Treat the session as limited: critical actions are
        # refused until APPROVAL_RECONFIRMED, and APPROVAL_REVOKED means end it.
        approval.merge!("provisional" => res["provisional"] ? true : false, "revoked" => res["revoked"] ? true : false,
                        "revokeReason" => res["revokeReason"], "reconfirmedAt" => res["reconfirmedAt"])
      end
      approval
    end

    # The browser echoes this token back while it waits. Signed with a key derived from
    # the API secret, it binds the approval to one user, action and transaction.
    def sign_guard_token(api_secret, claims)
      body = Util.b64url(Util.json(claims))
      "v1.#{body}.#{Util.b64url(Util.hmac(token_key(api_secret), body))}"
    end

    def verify_guard_token(api_secret, token)
      return nil if token.nil? || token.empty? || token.length > 4096

      parts = token.split(".", -1)
      return nil unless parts.length == 3 && parts[0] == "v1"
      return nil unless Util.secure_compare(Util.b64url(Util.hmac(token_key(api_secret), parts[1])), parts[2])

      claims = Util.parse_json(Util.b64url_decode(parts[1]).force_encoding("UTF-8"))
      return nil unless claims.is_a?(Hash) && claims["exp"].is_a?(Numeric) && claims["exp"] >= Util.now_ms

      claims
    rescue ArgumentError
      nil
    end

    def token_key(api_secret)
      Util.hmac(api_secret, "touchque-guard-token-v1")
    end
  end

  # Framework-agnostic step-up guard (the Rails concern is a thin wrapper over it).
  # Contract, the same in every Touchque server SDK:
  #   1st request            -> 202 {"touchque" => step, "token" => ...}  show the step in your UI
  #   repeat with the token   -> 202 while waiting (each answer carries the request's live "expiresAt"),
  #                              then the protected action runs once
  #   refused                 -> 403 / 408 / 423 / 429 {"touchque" => {"state" => ...}}
  #   first-time QR up        -> 202 {"touchque" => {"state" => "enroll", "expiresAt" => ...}} with no
  #                              "enroll": keep showing the QR; about 15 s before it expires a new one
  #                              comes with "enroll" => {"qrCodeDataUrl"} and new recovery codes
  #   no phone, enroll: false -> 202 {"touchque" => {"state" => "enroll", "reason" => "enrollment_off"}}: final
  # run(nil, ...) uses default_client (Touchque.client; set with default_client=); response(result)
  # gives the Rack-style answer to send.
  # Request headers the browser sends back: X-Touchque-Token, X-Touchque-Offline: 1,
  # X-Touchque-Code (+ X-Touchque-Code-Type: totp), X-Touchque-Browser (silent sign-ins),
  # X-Touchque-Device (the page's Device risk identification; adapters that have the parsed
  # body read its touchque_request_id field first).
  module Guard
    TOKEN_HEADER = "X-Touchque-Token"
    OFFLINE_HEADER = "X-Touchque-Offline"
    CODE_HEADER = "X-Touchque-Code"
    CODE_TYPE_HEADER = "X-Touchque-Code-Type"
    BROWSER_HEADER = "X-Touchque-Browser"
    DEVICE_HEADER = "X-Touchque-Device"
    # The form or JSON field the Device risk tag fills with the page's identification.
    DEVICE_RISK_FIELD = "touchque_request_id"

    TOKEN_TTL_MS = 10 * 60 * 1000
    MAX_BROWSER_PROOF = 4096
    STATUS = { "waiting" => 202, "enroll" => 202, "passkey_required" => 202, "offline" => 202, "approved" => 200,
               "rejected" => 403, "blocked" => 403, "expired" => 408, "frozen" => 423, "rate_limited" => 429 }.freeze
    WAITING = %w[waiting passkey_required offline].freeze
    # Steps whose token carries the request's expiry (claim "rx"): every poll answers an expiresAt.
    EXPIRING = %w[waiting passkey_required].freeze
    # A first-time QR this close to its expiry is replaced instead of kept on screen.
    ENROLL_MARGIN_MS = 15_000
    # The refusal message for a state when the guard set none (anything else: "The approval was refused.").
    REFUSAL_MESSAGES = {
      "rejected" => "The approval was rejected.",
      "expired" => "The approval expired. Try again.",
      "frozen" => "Too many rejected approvals. Try again later.",
      "rate_limited" => "Too many attempts. Try again later."
    }.freeze

    @unconfigured_logged = false

    class << self
      # @api private: the adapters logged once that the client cannot be built.
      attr_accessor :unconfigured_logged
    end

    module_function

    # The guard headers from a header getter (name => value or nil). device_risk is the
    # X-Touchque-Device header as it came ("" included), else nil; adapters then apply their
    # device_risk options with device_risk_input.
    def input_from_headers(get)
      device = get.call(DEVICE_HEADER)
      {
        token: presence(get.call(TOKEN_HEADER)),
        offline: %w[1 true].include?(get.call(OFFLINE_HEADER)),
        code: presence(get.call(CODE_HEADER)),
        code_type: presence(get.call(CODE_TYPE_HEADER)),
        device_risk: device.is_a?(String) ? device : nil
      }
    end

    # The page's Device risk identification an adapter forwards (run's device_risk):
    # - +source+ false: none;
    # - +source+ callable: what +call+ gives for it (default: source.call), a String only;
    # - otherwise the first non-empty String of +found+ (the parsed body's field first, then the
    #   header), else "" when one of them was an empty String.
    # With +required+ (the route's pages always carry the tag), an identification that is absent
    # becomes "": the page should have carried one (device_identification_missing, measured only).
    def device_risk_input(source, required, found, call: ->(fn) { fn.call })
      return nil if source == false

      value = if source.respond_to?(:call) || source.is_a?(Symbol)
                own = call.call(source)
                own.is_a?(String) ? own : nil
              else
                strings = found.call.select { |v| v.is_a?(String) }
                strings.find { |v| !v.empty? } || (strings.empty? ? nil : "")
              end
      value.nil? && required == true ? "" : value
    end

    # The touchque_request_id field of a parsed body (a Hash or ActionController::Parameters).
    def device_risk_field(body)
      return nil unless body.respond_to?(:[]) && !body.is_a?(String) && !body.is_a?(Array)

      body[DEVICE_RISK_FIELD]
    rescue StandardError
      nil
    end

    # +silent_sign_in+: false/nil (default), true, or { max_age_seconds: Integer >= 0 }.
    def assert_silent_sign_in!(option, who)
      return if option.nil? || option == true || option == false

      if option.is_a?(Hash) && (option.keys.map(&:to_s) - ["max_age_seconds"]).empty?
        max = option[:max_age_seconds] || option["max_age_seconds"]
        return if max.nil? || (max.is_a?(Integer) && max >= 0)
      end
      raise ArgumentError, "#{who}: silent_sign_in must be true, false or { max_age_seconds: Integer >= 0 }."
    end

    def silent_on?(option)
      option == true || option.is_a?(Hash)
    end

    # True when this request only polls an approval already on its way: a valid token
    # bound to this user/action/details, still waiting, or showing the first-time QR while
    # it is up (more than 15 s before it expires), and no offline switch or code. Relays do
    # not count it against the per-user push limit. Such an enroll poll can still start
    # (the user linked, or the QR is gone): relays charge that through run's before_start.
    # Renewing an expiring QR counts. +client+: as run's; nil is default_client, and false
    # while it cannot be built.
    def status_poll?(client, user, action, details: nil, reference_id: nil, token: nil, offline: false, code: nil)
      return false if user.to_s.empty? || token.to_s.empty? || offline || !code.to_s.empty?

      client ||= default_client
      return false unless client

      claims = Steps.verify_guard_token(client.api_secret, token)
      return false unless claims && bound?(claims, user, action, details, reference_id)
      return claims["ee"].is_a?(Integer) && Util.now_ms < claims["ee"] - ENROLL_MARGIN_MS if claims["st"] == "enroll"

      claims["rid"] ? WAITING.include?(claims["st"]) : false
    end

    # The headers for a result that is not an approval: Cache-Control: no-store,
    # Retry-After when the step has one (423, 429, and a 503 risk_unavailable) and, for status >= 400,
    # X-Touchque-State plus X-Touchque-Reason when the step has a reason. @touchque/web
    # rebuilds the step from them when a body has no "touchque" key; cross-origin pages
    # need them in Access-Control-Expose-Headers.
    def headers(result)
      step = result[:body].is_a?(Hash) && result[:body]["touchque"].is_a?(Hash) ? result[:body]["touchque"] : {}
      out = { "Cache-Control" => "no-store" }
      out["Retry-After"] = step["retryAfter"].to_s if step["retryAfter"]
      if result[:status] >= 400 && header_code?(step["state"])
        out["X-Touchque-State"] = step["state"]
        out["X-Touchque-Reason"] = step["reason"] if header_code?(step["reason"])
      end
      out
    end

    # A state or reason code that is safe as a header value.
    def header_code?(value)
      value.is_a?(String) && value.match?(/\A[A-Za-z0-9_.:-]{1,100}\z/)
    end

    def bound?(claims, user, action, details, reference_id)
      claims["u"] == user && claims["a"] == action && claims["d"] == Details.digest(details) && claims["r"] == reference_id
    end

    # Touchque.client for run(nil, ...) and the per-route adapters: built on the request,
    # kept once built. nil when it cannot be built (TQ_API_KEY / TQ_API_SECRET missing, a bad
    # key or URL), logged once per process through Touchque.logger; the guard then answers
    # 500 misconfigured, and a later request tries again. To fail fast at boot instead, call
    # Touchque.client there: it raises Touchque::ConfigError, naming what is missing.
    def default_client
      Touchque.client
    rescue ConfigError => e
      unless Guard.unconfigured_logged
        Guard.unconfigured_logged = true
        line = if e.message.end_with?(Client::MISSING_KEYS)
                 "[Touchque] TQ_API_KEY and TQ_API_SECRET are not set: routes guarded by Touchque answer 500 misconfigured."
               else
                 "[Touchque] #{e.message}"
               end
        Touchque.log :error, line
      end
      nil
    end

    # Makes +client+ the default client (Touchque.client) of run(nil, ...), status_poll?(nil,
    # ...) and require_touchque: the way to give them your own client (built with your
    # base_url, say; Touchque.logger is the SDK's logger). nil forgets it, so the next call
    # builds from Touchque.configure / the environment again.
    def default_client=(client)
      Touchque.client = client
    end

    # The 401 for a request without a signed-in user.
    def unauthenticated
      error(401, { "state" => "blocked", "reason" => "unauthenticated" }, "unauthenticated", "Sign in first.")
    end

    # The 500 for a setup error: missing keys, an undefined action type.
    def misconfigured
      error(500, { "state" => "blocked", "reason" => "misconfigured" }, "misconfigured", "Two-factor approval is not configured correctly.")
    end

    # What an error_body callable gets for a result with status >= 400:
    # { status:, code:, message:, touchque: }. code: the error's code, else the step's
    # reason, else its state; message: the error's message, else one for the state ("The
    # approval was rejected." ...); touchque: a copy of the step as it would be sent.
    def refusal(result)
      body = Util.deep_copy(result[:body]) # the callable may change what it gets, never the answer
      step = body["touchque"] || {}
      error = body["error"] || {}
      { status: result[:status], code: error["code"] || step["reason"] || step["state"],
        message: error["message"] || REFUSAL_MESSAGES.fetch(step["state"], "The approval was refused."), touchque: step }
    end

    # Your own error shape for a result with status >= 400, as the JSON text to send: what
    # +callable+ returns for refusal(result). What it encodes to decides (a Struct or Data as
    # its Hash, to_hash, an as_json Hash, else to_json): a JSON object gets "touchque" set
    # to the step, replacing yours, so @touchque/web still sees the state (no token is
    # added); anything else is sent as it is. When the callable raises, or its result cannot
    # be encoded, this logs "[Touchque] errorBody failed: ..." and returns the default body.
    def error_body(result, callable)
      json = jsonable(callable.call(refusal(result))).to_json
      return json unless json.start_with?("{")

      JSON.parse(json).merge("touchque" => result[:body]["touchque"]).to_json
    rescue StandardError => e
      Touchque.log :error, "[Touchque] errorBody failed: #{e.message}"
      result[:body].to_json
    end

    JSON_TYPE = "application/json; charset=utf-8"

    # The HTTP answer for a result of run that is not an approval, Rack style:
    # [status, headers, body], the body as JSON text: what require_touchque and the relay
    # send for it. headers: content-type, cache-control: no-store, retry-after on 423 / 429
    # and, on 400 and above, x-touchque-state / x-touchque-reason (lower-case names, as Rack 3
    # wants). +error_body+: a callable for your own error shape on 400 and above, as
    # error_body(result, callable): one that raises, or a result that cannot be encoded, is
    # logged and the default body sent. An approval raises ArgumentError: run your action.
    #
    #   status, headers, body = Touchque::Guard.response(result)
    #   [status, headers, [body]] # a Rack response
    def response(result, error_body: nil)
      raise ArgumentError, "Guard.response: the result is an approval: run your action instead" if result[:approved]
      unless error_body.nil? || error_body.respond_to?(:call)
        raise ArgumentError, "Guard.response: error_body must respond to call"
      end

      body = error_body && result[:status] >= 400 ? Guard.error_body(result, error_body) : result[:body].to_json
      out = { "content-type" => JSON_TYPE }
      Guard.headers(result).each { |name, value| out[name.downcase] = value }
      [result[:status], out, body]
    end

    # An error_body result in the form it is encoded in: a Struct or Data as its Hash, an
    # object with to_hash as that, one whose as_json is a Hash as that; anything else as it is.
    def jsonable(value)
      case value
      when Hash, Array, String, Numeric, Symbol, true, false, nil then value
      when Struct then value.to_h
      else
        return value.to_h if defined?(::Data) && value.is_a?(::Data)
        return value.to_hash if value.respond_to?(:to_hash)

        json = value.respond_to?(:as_json) ? value.as_json : nil
        json.is_a?(Hash) ? json : value
      end
    end

    # Runs one step of the guard: {status: 200, approved: approval} (run your protected
    # action once) or {status:, body: {"touchque" => step, "token" => ...}} to send back as
    # response(result) gives it.
    # +client+: your Touchque::Client, or nil for default_client (Touchque.client, built on
    # the first request that needs it; while it cannot be built the answer is 500
    # misconfigured, 401 unauthenticated without a user, logged once).
    # +enroll+: false for a guard that may not show the linking QR: a user with no phone gets
    # 202 {"state" => "enroll", "reason" => "enrollment_off"}.
    # +ip+, +user_agent+: the browser's, for the push and for a linking QR or its renewal (the
    # phone shows where the QR was asked for).
    # Silent sign-ins: with +silent_sign_in+ on, a new attempt that carries a browser
    # proof first asks Touchque (risk.check); only an answer of exactly prompt: false
    # approves at once with no push. Otherwise, and on any error, the usual push starts.
    # +before_start+ (for rate limiters): called at most once, only for a poll with a
    # first-time QR token, right before it would start instead of keeping the QR (the user
    # linked: the silent check or the push; the QR expired, is about to, or is gone: a new
    # QR). Return nil or false to go on, or a result ({status:, body:}) to answer instead;
    # anything else fails closed (503 unavailable), so nothing starts. A relay charges the
    # user's budget there, since status_poll? exempted that poll.
    # +device_risk+: the page's Device risk identification as it came (touchque_request_id or
    # X-Touchque-Device). A new attempt sends it as device_risk_request_id on the push and on the
    # silent check; polls start nothing and send nothing. "" says the page should have carried one
    # and did not (measured only); nil: the page has no tag. The push after a silent check that
    # asked names the check's correlationId as its parent_correlation_id.
    # +passkey_capable+: your page can run the passkey step ("passkey_required", e.g. @touchque/web
    # with the relay mounted): when the risk check asks for a phishing-resistant approval and the
    # user has a passkey, the step is the passkey instead of a push. Default false.
    def run(client, user, action, details: nil, reference_id: nil, ip: nil, user_agent: nil, token: nil, offline: false,
            code: nil, code_type: nil, enroll: true, browser_proof: nil, silent_sign_in: false, context: nil, before_start: nil,
            device_risk: nil, passkey_capable: false)
      return unauthenticated if user.to_s.empty?

      client ||= default_client
      return misconfigured unless client

      norm = Details.normalize(details)
      norm = nil if norm.empty?
      base = { "u" => user, "a" => action, "d" => Details.digest(details), "r" => reference_id }
      secret = client.api_secret
      issue = lambda do |step, extra = {}|
        step = step.merge("details" => norm) if norm && step["details"].nil? && step["state"] != "blocked"
        claims = base.merge("st" => step["state"], "rid" => step["requestId"], "n" => step["number"],
                            "oc" => step.dig("offline", "challengeId"), "exp" => Util.now_ms + TOKEN_TTL_MS)
        claims["cc"] = step["caseCode"] if step["caseCode"]
        # A push or passkey: its token carries when the request expires (rx), for polls without a live expiry.
        if EXPIRING.include?(step["state"])
          expiry = Steps.iso_ms(step["expiresAt"])
          claims["rx"] = expiry if expiry
        end
        # A first-time QR: its token carries when the QR expires (ee), so polls keep it on screen.
        if step["state"] == "enroll" && step["enroll"].is_a?(Hash) && !step["enroll"]["qrCodeDataUrl"].to_s.empty?
          ee = Steps.iso_ms(step["enroll"]["expiresAt"])
          claims["ee"] = ee if ee
        end
        claims.merge!(extra)
        { status: STATUS.fetch(step["state"]), body: { "touchque" => step.compact, "token" => Steps.sign_guard_token(secret, claims) } }
      end

      begin
        claims = Steps.verify_guard_token(secret, token)
        bound = claims && bound?(claims, user, action, details, reference_id) ? claims : nil
        rid = bound && bound["rid"]
        n = bound && bound["n"]
        oc = bound && bound["oc"]
        st = bound && bound["st"]
        # The request's expiry (rx) stays with it: waiting / passkey answers carry it as expiresAt (the
        # live one from Touchque's status answer when there is one), and the offline steps carry it on.
        rx = bound && bound["rx"].is_a?(Integer) ? bound["rx"] : nil
        keep_rx = rx ? { "rx" => rx } : {}
        expiring = lambda do |step, live = nil|
          at = live || rx
          at ? step.merge("expiresAt" => Steps.iso_of(at)) : step
        end
        keep = { "oc" => oc, "rid" => rid, "n" => n }.merge(keep_rx)

        # Offline: the user typed the code from the phone.
        if bound && !code.to_s.empty? && (st == "offline" || code_type == "totp")
          totp = code_type == "totp"
          res = totp ? client.offline.verify_totp(user, code, type: action, client_ip: ip, request_id: rid) : client.offline.verify(oc.to_s, code)
          for_this = (res["externalUsername"].to_s.empty? || res["externalUsername"].downcase == user.downcase) &&
                     (res["type"].to_s.empty? || res["type"] == action)
          if res["approved"] && for_this
            return { status: 200, approved: {
              "requestId" => oc || "offline-totp", "user" => user, "action" => action,
              "assurance" => { "phishingResistant" => false, "method" => totp ? "offline_totp" : "offline_code" },
              "confirmedVia" => totp ? "OFFLINE_TOTP" : "OFFLINE_CODE", "approvalProof" => nil
            } }
          end
          if res["reason"] == "invalid_code" && !totp
            return issue.call({ "state" => "offline", "offline" => { "challengeId" => oc.to_s, "attemptsLeft" => res["attemptsLeft"] } }, keep)
          end
          return issue.call({ "state" => "offline", "reason" => "invalid_code" }, keep) if res["reason"] == "invalid_code"
          # The phone rejected the push this QR belongs to: the whole sign-in is over.
          return issue.call({ "state" => "rejected", "requestId" => rid, "reason" => "request_rejected" }) if res["reason"] == "request_rejected"
          # The push now waits for a passkey (Vishing Shield): no code may finish it.
          if res["reason"] == "passkey_required" && rid
            return issue.call(expiring.call({ "state" => "passkey_required", "requestId" => rid, "number" => n }), { "n" => n })
          end

          return issue.call({ "state" => res["reason"] == "expired" ? "expired" : "blocked", "reason" => res["reason"] || "offline_failed" })
        end

        if offline
          begin
            # Tie the QR to the push it follows: a phone-side rejection kills it; number matching carries over.
            ch = client.offline.challenge(user, type: action, details: norm, client_ip: ip, user_agent: user_agent, request_id: rid)
            offline_step = ch.slice("challengeId", "qrDataUrl", "expiresAt", "totpAvailable")
            offline_step["challengeCode"] = ch["challengeCode"] if ch["challengeCode"] && !ch["challengeCode"].empty?
            return issue.call({ "state" => "offline", "offline" => offline_step }, { "rid" => rid, "n" => ch["challengeCode"] || n }.merge(keep_rx))
          rescue APIError => e
            err = e.code || e.error
            return issue.call({ "state" => "rejected", "requestId" => rid, "reason" => "request_rejected" }) if e.status == 409 && err == "request_rejected"
            if rid && err == "passkey_required"
              return issue.call(expiring.call({ "state" => "passkey_required", "requestId" => rid, "number" => n }), { "n" => n })
            end
            return issue.call({ "state" => "blocked", "reason" => e.code || e.error || "offline_unavailable" }) if e.status < 500

            raise
          end
        end

        # Waiting on a push / passkey, or the offline QR next to a push still open: poll, run once approved.
        if bound && rid && WAITING.include?(st)
          now = Steps.check(client, rid)
          # The live expiry: a switch to a passkey during a call extends it. The new token keeps it (rx).
          live = Steps.iso_ms(now["expiresAt"])
          if now["state"] == "approved"
            begin
              return { status: 200, approved: Steps.complete(client, rid, user, action, details: details, reference_id: reference_id) }
            rescue APIError => e
              raise unless e.status == 409

              return issue.call({ "state" => "expired", "reason" => e.code || "already_used" })
            end
          end
          # The push behind the QR moved to a passkey after a tap during a call.
          if st == "offline" && now["state"] == "passkey_required"
            return issue.call(expiring.call({ "state" => "passkey_required", "requestId" => rid, "number" => n }, live), { "n" => n })
          end
          # Nothing changed for the user: keep showing the QR they have.
          if st == "offline" && %w[waiting expired].include?(now["state"])
            return issue.call({ "state" => "offline", "offline" => { "challengeId" => oc.to_s } }, live ? keep.merge("rx" => live) : keep)
          end
          if %w[waiting passkey_required].include?(now["state"])
            waiting = expiring.call({ "state" => now["state"], "requestId" => rid, "number" => n }, live)
            # "Why?": the case code stays on screen while it waits, and so does when the request expires.
            waiting["caseCode"] = bound["cc"] if bound["cc"]
            return issue.call(waiting, { "n" => n })
          end
          return issue.call({ "state" => now["state"], "requestId" => rid })
        end

        # The first-time QR is up: while the phone is not linked and the QR lives, keep it on screen
        # (no new secret, no push); the page keeps the QR and recovery codes it shows. Linked,
        # expiring or gone: start.
        if bound && st == "enroll" && (ee = bound["ee"]).is_a?(Integer)
          if link_state(client, user) == false && Util.now_ms < ee - ENROLL_MARGIN_MS
            return issue.call({ "state" => "enroll", "expiresAt" => Steps.iso_of(ee) }, { "ee" => ee })
          end

          # This poll starts after all (a push, or a new QR): the caller may charge or refuse it first.
          # Anything truthy it returns is the answer; what is not a result fails closed (503).
          instead = before_start&.call
          if instead
            unless instead.is_a?(Hash) && instead[:status].is_a?(Integer) && instead[:body].is_a?(Hash)
              raise ArgumentError, "before_start must return nil or false to go on, or a result { status:, body: } to answer"
            end

            return instead
          end
        end

        # Anything else (no or foreign token, enrollment finished, new attempt): start.
        proof = browser_proof.is_a?(String) && !browser_proof.empty? && browser_proof.length <= MAX_BROWSER_PROOF ? browser_proof : nil
        device_risk_request_id = device_risk.is_a?(String) ? device_risk : nil
        # The silent check's correlationId: the push that follows is the same sign-in.
        parent_correlation_id = nil
        if proof && silent_on?(silent_sign_in)
          silent, parent_correlation_id = silent_approval(client, user, action, proof, ip, user_agent, silent_sign_in, context,
                                                          device_risk_request_id)
          return { status: 200, approved: silent } if silent
        end
        issue.call(Steps.start(client, action, user, details: norm, reference_id: reference_id, ip: ip, user_agent: user_agent,
                                                     enroll: enroll, browser_proof: proof, context: context,
                                                     device_risk_request_id: device_risk_request_id,
                                                     parent_correlation_id: parent_correlation_id, passkey_capable: passkey_capable == true))
      rescue ConfigError => e
        Touchque.log :error, "[Touchque] #{e.message}"
        misconfigured
      rescue RiskUnavailableError => e
        # The risk check gave no verdict and the workspace refuses then: nothing reached the phone.
        # Same answer as an outage, plus when to try again and the case code.
        step = { "state" => "blocked", "reason" => "unavailable", "retryAfter" => e.retry_after }
        step["caseCode"] = e.case_code if e.case_code
        error(503, step, "unavailable", "Two-factor approval is temporarily unavailable.")
      rescue StandardError => e
        # Anything else (Touchque unreachable, an approval for another transaction, a bug)
        # fails closed with the contract's 503, never a bare 500.
        Touchque.log :error, "[Touchque] approval failed: #{e.class}: #{e.message}"
        error(503, { "state" => "blocked", "reason" => "unavailable" }, "unavailable", "Two-factor approval is temporarily unavailable.")
      end
    end

    def error(status, step, code, message)
      { status: status, body: { "touchque" => step, "error" => { "code" => code, "message" => message } } }
    end

    # Whether a phone is linked to the user (used, or a deviceId); nil when Touchque does
    # not know the user (404: the QR is gone). Other errors raise.
    def link_state(client, user)
      current = client.auth.get_user(user)
      current["used"] || current["deviceId"] ? true : false
    rescue APIError => e
      raise unless e.status == 404

      nil
    end

    # Fails closed: only an answer of exactly prompt: false approves. Returns [approval,
    # correlation_id]: when the check asks, the check's correlationId for the push that follows.
    def silent_approval(client, user, action, proof, ip, user_agent, option, context, device_risk_request_id = nil)
      max_age = option.is_a?(Hash) ? (option[:max_age_seconds] || option["max_age_seconds"]) : nil
      res = client.risk.check(user, type: action, client_ip: ip, user_agent: user_agent, browser_proof: proof,
                                    max_age_seconds: max_age, context: context, device_risk_request_id: device_risk_request_id)
      return [nil, res["correlationId"].is_a?(String) ? res["correlationId"] : nil] unless res["prompt"] == false

      approval = {
        "requestId" => "silent", "user" => user, "action" => action,
        "assurance" => { "phishingResistant" => false, "method" => "silent" },
        "confirmedVia" => "SILENT", "approvalProof" => nil,
        # Nothing was sent to the phone; why Touchque let this known browser in.
        "reasons" => res["reasons"]
      }
      [approval, nil]
    rescue StandardError => e
      Touchque.log :warn, "[Touchque] silent sign-in check failed, asking the phone: #{e.class}: #{e.message}"
      [nil, nil]
    end

    def presence(value)
      value.nil? || value.to_s.empty? ? nil : value.to_s
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/approvals.rb — details digest, Touchque::ApprovalProof.verify (pin the key)
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  # Transaction details the way the API normalizes and digests them.
  module Details
    # What JavaScript's trim removes, as the API trims: ASCII and Unicode spaces (U+00A0,
    # U+202F...), line separators and the BOM. String#strip knows only the ASCII ones.
    SPACE = "[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]"
    TRIM = /\A#{SPACE}+|#{SPACE}+\z/

    module_function

    # A Hash ({"Amount" => "250 EUR"}) or a list of {label:, value:} as
    # [{"label", "value"}] with trimmed strings.
    def normalize(details)
      return [] if details.nil? || details.empty?

      pairs = if details.is_a?(Hash)
                details.map { |label, value| [label.to_s, value.to_s] }
              else
                details.map do |d|
                  d = Util.stringify(d)
                  [d["label"].to_s, d["value"].to_s]
                end
              end
      pairs.map { |label, value| { "label" => trim(label), "value" => trim(value) } }
    end

    def trim(text)
      text.ascii_only? || text.encoding == Encoding::UTF_8 ? text.gsub(TRIM, "") : text.strip
    end

    # SHA-256 (hex) over the normalized details joined as label US value RS label...;
    # "" for no details. The phone signs this digest (ApprovalProof).
    def digest(details)
      pairs = normalize(details)
      return "" if pairs.empty?

      Util.sha256_hex(pairs.map { |p| "#{p["label"]}\u001f#{p["value"]}" }.join("\u001e"))
    end
  end

  # Verifies the device-signed proof of an approval ("what you see is what you sign").
  # When the phone holds a hardware key (Secure Enclave / Android Keystore), every
  # approval is signed over the request id, the action type, the number-match code and
  # a digest of the details the user was shown. The proof arrives in the SUCCESS webhook
  # ("approvalProof") and in the consumed approval. Verifying it does not require
  # trusting Touchque.
  module ApprovalProof
    PREFIX = "touchque-approve:v2"

    module_function

    # True only if +proof+ was signed by the device key over exactly the request, action
    # type, challenge code and details you expect. Pin the device with
    # +expected_public_key+ (the base64 key you stored for this user), or pass
    # allow_unpinned_key: true for trust on first use. Never raises.
    def verify(proof, request_id:, type:, details: nil, challenge_code: nil, expected_public_key: nil, allow_unpinned_key: false)
      return false unless proof.is_a?(Hash)

      proof = Util.stringify(proof)
      return false unless proof["version"] == "v2" && proof["algorithm"] == "ECDSA-P256-SHA256"

      public_key = proof["publicKey"]
      message = proof["message"]
      signature = proof["signature"]
      return false unless [public_key, message, signature].all?(String)

      if expected_public_key && !expected_public_key.empty?
        return false unless Util.secure_compare(expected_public_key, public_key)
      elsif allow_unpinned_key != true
        return false
      end
      expected = [PREFIX, request_id.to_s, type.to_s, challenge_code.to_s, Details.digest(details)].join("\n")
      return false unless Util.secure_compare(expected, message)

      raw = public_key.unpack1("m0")
      return false unless raw.bytesize == 65 && raw.getbyte(0) == 4

      sig = signature.unpack1("m0")
      return false if sig.empty?

      key = OpenSSL::PKey.read(AgentKeys::P256_SPKI + raw)
      key.verify(OpenSSL::Digest.new("SHA256"), sig, message)
    rescue StandardError
      false
    end
  end

  # What a partner's server checks before executing what an AI agent asked for: the
  # approval token's claims match the transaction (person, action type, authorization
  # details) and, offline, its ES256 signature against Touchque's keys
  # (GET /agents/jwks.json). Amounts compare as decimals ("500" = "500.00"), IBANs
  # without spaces in any case, currencies in any case; a Hash matches a token with
  # exactly one entry, an Array matches entry by entry.
  module ApprovalToken
    module_function

    # {"header", "claims"} WITHOUT checking the signature.
    def decode(token)
      parts = JWS.split(token)
      raise ApprovalMismatchError, "not an approval token" unless parts

      { "header" => parts[0], "claims" => parts[1] }
    end

    # Does +details+ (a token's authorization_details) say what +expected+ says?
    def matches?(details, expected)
      return false unless details.is_a?(Array)

      expected = Util.stringify(expected)
      if expected.is_a?(Array)
        return false unless details.length == expected.length

        return expected.each_with_index.all? { |e, i| partial(details[i], e) }
      end
      details.length == 1 && partial(details[0], expected)
    end

    # Raises ApprovalMismatchError unless the claims say what you expect.
    def assert_matches!(claims, user: nil, type: nil, authorization_details: nil)
      if user && claims["sub"] != user
        raise ApprovalMismatchError, "the approval is for another person"
      end
      if type && claims["type"] != type
        raise ApprovalMismatchError, "the approval is for another action type (#{claims["type"]})"
      end
      if authorization_details && !matches?(claims["authorization_details"], authorization_details)
        raise ApprovalMismatchError, "the approved details differ from what you are about to execute"
      end

      true
    end

    # Verifies an approval token offline: typ touchque-approval+jwt, ES256 by a key of
    # +jwks+, not expired (30 s leeway), aud equal to +audience+, then the expectation.
    # +audience+ is required: /agents/jwks.json is one key set for every Touchque
    # workspace, so without it a token Touchque signed for another workspace would pass.
    # Pass your own (tq.agents.approval_audience, touchque:workspace:<id>), or use
    # tq.agents.verify_approval_token, which fills it in.
    # Does NOT make it single-use: agents.redeem_approval does.
    def verify_with(token, jwks, audience: nil, user: nil, type: nil, authorization_details: nil, now: nil)
      if !audience.is_a?(String) || audience.empty?
        raise ApprovalMismatchError, "audience is required: your workspace's touchque:workspace:<id> (tq.agents.approval_audience)"
      end
      parts = JWS.split(token)
      raise ApprovalMismatchError, "not an approval token" unless parts

      header, claims, input, sig = parts
      unless header["typ"] == "touchque-approval+jwt" && header["alg"] == "ES256"
        raise ApprovalMismatchError, "not an approval token (typ/alg)"
      end

      jwk = (Util.stringify(jwks)["keys"] || []).reverse.find do |k|
        k["kid"] == header["kid"] && k["kty"] == "EC" && k["crv"] == "P-256"
      end
      raise ApprovalMismatchError, "signed by an unknown key" unless jwk
      raise ApprovalMismatchError, "the signature does not verify" unless JWS.verify("ES256", jwk, input, sig)

      exp = claims["exp"]
      raise ApprovalMismatchError, "the approval token expired" unless exp.is_a?(Numeric) && exp + 30 >= (now || Util.now)
      aud = claims["aud"]
      raise ApprovalMismatchError, "the approval token names no workspace" if !aud.is_a?(String) || aud.empty?
      raise ApprovalMismatchError, "the approval token is for another workspace" if aud != audience

      assert_matches!(claims, user: user, type: type, authorization_details: authorization_details)
      claims
    end

    def decimal(value)
      text = value.to_s.strip
      return nil unless text.match?(/\A\d+(\.\d+)?\z/)

      whole, frac = text.split(".", 2)
      whole = whole.sub(/\A0+/, "")
      whole = "0" if whole.empty?
      frac = (frac || "").sub(/0+\z/, "")
      frac.empty? ? whole : "#{whole}.#{frac}"
    end

    def same(key, actual, expected)
      return partial(actual, expected) if expected.is_a?(Hash) || expected.is_a?(Array)

      case key
      when "amount"
        !decimal(actual).nil? && decimal(actual) == decimal(expected)
      when "iban", "currency"
        actual.is_a?(String) && actual.gsub(/\s+/, "").upcase == expected.to_s.gsub(/\s+/, "").upcase
      else
        scalar_equal(actual, expected)
      end
    end

    def partial(actual, expected)
      if expected.is_a?(Array)
        return false unless actual.is_a?(Array) && actual.length == expected.length

        return expected.each_with_index.all? do |e, i|
          e.is_a?(Hash) || e.is_a?(Array) ? partial(actual[i], e) : scalar_equal(actual[i], e)
        end
      end
      return scalar_equal(actual, expected) unless expected.is_a?(Hash)
      return false unless actual.is_a?(Hash)

      expected.all? { |k, v| actual.key?(k) && same(k, actual[k], v) }
    end

    def scalar_equal(a, b)
      return a == b unless a.is_a?(Numeric) && b.is_a?(Numeric)

      a.to_r == b.to_r
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/resources/login.rb — tq.login (request/status/verify/report_fraud) and tq.offline
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  module Resources
    # Setup secrets (the QR code the Touchque app scans) and a user's link status.
    class Auth
      def initialize(http)
        @http = http
      end

      # A new setup secret: show +qrCodeDataUrl+ so the Touchque app links the phone.
      # 409 when an unscanned or used secret exists (reset_secret issues a new one).
      # client_ip:, user_agent: the browser asking for the QR, from its request as for
      # login.request (and sent the same way). Touchque keeps where a QR was asked for on its
      # servers, never in the QR, and the phone shows it before it links (validate_secret's
      # "setupContext"); with neither, the QR has none.
      def generate_secret(external_username, client_ip: nil, user_agent: nil)
        @http.post("/auth/generate-secret", secret_body(external_username, client_ip, user_agent))
      end

      # A new setup secret in place of the user's current one. Takes client_ip: and
      # user_agent: as generate_secret does, and Touchque records where the new QR was asked for
      # the same way: with neither, it has none (the last QR's is not carried over).
      def reset_secret(external_username, client_ip: nil, user_agent: nil)
        @http.post("/auth/secret/reset", secret_body(external_username, client_ip, user_agent))
      end

      # The phone's call: what the Touchque app asks after scanning a first-time QR. "valid",
      # "externalUsername", the workspace's brand ("integration") and "setupContext", where the
      # QR was asked for: a Touchque::SetupContext, or nil when none was recorded (a QR asked for
      # without a browser, an older QR or Touchque). Its "farFromPhone" is measured from whoever
      # calls this: called from your server, from your server's address, not the phone's.
      # APIError 404 for an unknown or replaced secret, 409 when it was used, 410 when it expired.
      def validate_secret(secret)
        res = @http.post("/auth/secret/validate", { "secret" => secret })
        res.is_a?(Hash) ? res.merge("setupContext" => SetupContext.parse(res["setupContext"])) : res
      end

      # A user's link status without sending a push: +used+ flips true and +deviceId+ is
      # set once the app scans the secret. +device+ is the linked phone's self-reported
      # posture (device trust), nil before a phone is linked. APIError 404 for an unknown user.
      def get_user(external_username)
        @http.get("/users/#{Util.seg(external_username)}")
      end

      private

      # The browser fields go out as Login#request sends them: each unless nil, as given.
      def secret_body(external_username, client_ip, user_agent)
        body = { "externalUsername" => external_username }
        body["clientIp"] = client_ip unless client_ip.nil?
        body["userAgent"] = user_agent unless user_agent.nil?
        body
      end
    end

    # Push approvals on the user's phone: request, status, wait, use once, report fraud.
    class Login
      FRAUD_REASONS = %w[chargeback account_takeover social_engineering other].freeze

      def initialize(http)
        @http = http
      end

      # A push to the user's phone (returns at once).
      #
      # details: transaction context for the approval screen, {"Amount" => "250 EUR"} or
      # [{label:, value:}], at most 8 lines (labels <= 40, values <= 120 characters). Build
      # it from server-side state. browser_proof: the X-Touchque-Browser header (silent
      # sign-ins), passed through untouched. context: for your Touchque Actions only.
      # security_changes: {password:, mfa:, device:, email:, phone:} => Time / ISO 8601 /
      # epoch ms, when each last changed in your system. destination: {kind:, value:, known:}
      # where the action sends money (shown in full on the phone). locale: "tr" or "en".
      #
      # device_risk_request_id: the page's Device risk identification as it came (the tag's
      # touchque_request_id field, the X-Touchque-Device header, deviceRisk.identify): sent
      # whenever it is a String, cut to 64 characters; "" says the page should have carried one
      # and did not (device_identification_missing, measured only). Leave it out (nil) on pages
      # without the tag. parent_correlation_id: the sign-in this request belongs to, the
      # "correlationId" of the risk.check (or the passkey sign-in step-up) that came before it for
      # the same user, within 10 minutes; Touchque's risk engine then reads them as one sign-in
      # (any other value is ignored). passkey_capable: true when your page can run a passkey
      # ceremony for this request: when the risk check asks for a phishing-resistant approval and
      # the user has a passkey, the request waits for the passkey ("requiresPasskey") instead of
      # a push. The answer has "caseCode", "reasons" and "riskLevel" (low, medium, high,
      # critical, unknown or unavailable). A 503 risk_unavailable raises RiskUnavailableError.
      def request(external_username, type: "LOGIN", reference_id: nil, client_ip: nil, user_agent: nil,
                  require_biometric: false, require_number_match: false, details: nil, browser_proof: nil,
                  context: nil, challenge_digits: nil, expires_in: nil, client_signals: nil,
                  security_changes: nil, destination: nil, locale: nil, qr_pairing: nil, device_risk: nil, device_risk_request_id: nil, reply: nil,
                  parent_correlation_id: nil, passkey_capable: false)
        body = { "externalUsername" => external_username, "type" => type || "LOGIN" }
        # An empty reference is no reference (the API answers null for it).
        body["referenceId"] = reference_id unless reference_id.to_s.empty?
        body["clientIp"] = client_ip unless client_ip.nil?
        body["userAgent"] = user_agent unless user_agent.nil?
        body["requireBiometric"] = true if require_biometric
        body["requireNumberMatch"] = true if require_number_match
        body["challengeDigits"] = challenge_digits if [2, 3].include?(challenge_digits)
        # How long the push waits for the person: 30 (default) to 300 seconds.
        body["expiresIn"] = expires_in unless expires_in.nil?
        # A browser pairing by QR code (qr_pairings), confirmed on the phone: only that phone is asked, once.
        body["qrPairing"] = qr_pairing unless qr_pairing.to_s.empty?
        # Ask the person to type back on the phone a sign-in code another service sent them:
        # { kind: "code", key: Touchque::CodeReply.new_key["publicKey"], channel: "sms", target: "+**********26" }.
        # status(id)["reply"]["ct"] holds only the ciphertext: Touchque::CodeReply.open opens it. Not with qr_pairing.
        body["reply"] = Util.stringify(reply) if reply
        body["clientSignals"] = client_signals if client_signals && !client_signals.empty?
        # device_risk: / device_risk_request_id: the Touchque Device Risk identification (from the
        # Device Risk SDK's tag or identify call); optional. Its signals only ever ask for more.
        body["deviceRisk"] = device_risk unless device_risk.to_s.empty?
        request_id = RiskEvidence.request_id_of(device_risk_request_id)
        body["deviceRiskRequestId"] = request_id unless request_id.nil?
        body["parentCorrelationId"] = parent_correlation_id if parent_correlation_id.is_a?(String) && !parent_correlation_id.empty?
        body["passkeyCapable"] = true if passkey_capable == true
        body["details"] = Util.stringify(details) if details && !details.empty?
        body["browserProof"] = browser_proof if browser_proof && !browser_proof.empty?
        body["context"] = Util.stringify(context) if context && !context.empty?
        body["securityChanges"] = self.class.security_changes_body(security_changes) if security_changes && !security_changes.empty?
        body["destination"] = Util.stringify(destination) if destination && !destination.empty?
        body["locale"] = locale if locale && !locale.empty?
        @http.post("/login/request", body)
      end

      # Times go out as ISO 8601 UTC; strings and epoch milliseconds as given.
      def self.security_changes_body(changes)
        changes.each_with_object({}) do |(kind, at), out|
          next if at.nil?

          out[kind.to_s] = at.respond_to?(:utc) ? at.utc.strftime("%Y-%m-%dT%H:%M:%S.%LZ") : at
        end
      end

      # Where a request is now: PENDING, CONFIRMED, REJECTED or EXPIRED. The answer repeats the
      # request's "riskLevel" (absent from older servers).
      def status(request_id)
        @http.get("/login/status/#{Util.seg(request_id)}")
      end

      # Asks the phone and polls until the user approves or rejects (every 0.4 s, up to
      # +timeout+ seconds). With number matching the user picks a number on the phone:
      # +on_challenge+ (or the block) gets {"requestId", "challengeCode", "expiresAt",
      # "reasons", "caseCode"} right after the request exists and before any waiting.
      # Show +challengeCode+ to the user now; the phone asks for it. An error it raises
      # is logged and ignored.
      #
      # Raises PasskeyRequiredError (policy: no push was sent; step_up: tapped during a
      # call), RejectedError, or TimeoutError.
      def verify(external_username, type: "LOGIN", timeout: 30, poll_interval: 0.4, on_challenge: nil, **options, &block)
        on_challenge ||= block
        sent = request(external_username, type: type, **options)
        request_id = sent["requestId"]
        raise PasskeyRequiredError.new(request_id) if sent["requiresPasskey"]

        if on_challenge
          challenge = { "requestId" => request_id, "expiresAt" => sent["expiresAt"] }
          %w[challengeCode reasons caseCode].each { |k| challenge[k] = sent[k] if sent[k] && !(sent[k].respond_to?(:empty?) && sent[k].empty?) }
          begin
            on_challenge.call(challenge)
          rescue StandardError => e
            # The caller's callback must not stop the wait.
            Touchque.log :warn, "[Touchque] on_challenge failed: #{e.class}: #{e.message}"
          end
        end
        wait(request_id, sent["challengeCode"], timeout, poll_interval)
      end

      # Waits for a request you already sent.
      def wait_for_approval(request_id, timeout: 30, poll_interval: 0.4)
        wait(request_id, nil, timeout, poll_interval)
      end

      # Approves a pending request with one of the user's recovery codes (no phone).
      def approve_with_recovery_code(request_id, code)
        @http.post("/login/recovery", { "requestId" => request_id, "code" => code })
      end

      # Uses an approved request exactly once. The first call on a CONFIRMED request wins
      # atomically; every later call raises APIError with code +already_used+ (409).
      def consume(request_id)
        @http.post("/login/#{Util.seg(request_id)}/consume", {})
      end

      # Reports a request you later learned was fraud (a chargeback, a confirmed account
      # takeover, a scam the user was talked into). The risk engine learns from it; the
      # request's status does not change. A repeat answers "alreadyReported" => true.
      def report_fraud(request_id, reason: nil, note: nil)
        raise ConfigError, "report_fraud() needs the request id" if request_id.to_s.empty?

        @http.post("/login/#{Util.seg(request_id)}/report-fraud", Util.compact({ "reason" => reason, "note" => note }))
      end

      private

      def wait(request_id, challenge_code, timeout, interval)
        deadline = Time.now + timeout
        loop do
          s = status(request_id)
          case s["status"]
          when "CONFIRMED"
            return {
              "approved" => true, "status" => "CONFIRMED", "requestId" => request_id,
              "challengeCode" => challenge_code, "assurance" => s["assurance"], "confirmedVia" => s["confirmedVia"],
              # Vishing Shield: approved during a call; critical actions wait for the phone to re-confirm.
              "provisional" => s["provisional"] ? true : false
            }
          when "REJECTED" then raise RejectedError.new(request_id)
          when "EXPIRED" then raise TimeoutError.new("Touchque: request '#{request_id}' expired before it was approved.", request_id)
          end
          # Vishing Shield: tapped during a call, the request now waits for a passkey in the browser.
          raise PasskeyRequiredError.new(request_id, "step_up") if s["status"] == "PENDING" && s["requiresPasskey"]
          if Time.now + interval > deadline
            raise TimeoutError.new("Touchque: request '#{request_id}' was not approved within #{timeout}s. The user did not respond in time.", request_id)
          end

          sleep interval
        end
      end
    end

    # WebAuthn / FIDO2 (passkeys), the backend half: the ceremony runs in the browser
    # (@touchque/web); your backend relays its JSON through these methods.
    class WebAuthn
      def initialize(http)
        @http = http
      end

      # Registration step 1. +approval_request_id+: a PASSKEY_ENROLL request the user approved
      # on their linked phone (403 enrollment_approval_required otherwise).
      def register_options(external_username, discoverable: false, approval_request_id: nil)
        body = { "externalUsername" => external_username }
        body["discoverable"] = true if discoverable
        body["approvalRequestId"] = approval_request_id if approval_request_id && !approval_request_id.empty?
        @http.post("/webauthn/register/options", body)
      end

      def register_verify(external_username, response, label: nil)
        body = { "externalUsername" => external_username, "response" => response }
        body["label"] = label unless label.nil?
        @http.post("/webauthn/register/verify", body)
      end

      # Second factor: options scoped to a pending request.
      def authenticate_options(request_id)
        @http.post("/webauthn/login/options", { "requestId" => request_id })
      end

      def authenticate_verify(request_id, response)
        @http.post("/webauthn/login/verify", { "requestId" => request_id, "response" => response })
      end

      # Whether passkey sign-in (passwordlessLoginEnabled) is on for your workspace.
      # Ask before your sign-in page shows its passkey button and passkey autofill:
      # when it is off, primary_options answers 403 passwordless_login_disabled.
      # { "enabled" => bool, "userVerification" => "required" | "preferred" | nil }.
      def primary_availability
        raw = @http.get("/webauthn/authenticate/primary/availability") || {}
        enabled = raw["enabled"] == true
        uv = raw["userVerification"]
        { "enabled" => enabled, "userVerification" => enabled && %w[required preferred].include?(uv) ? uv : nil }
      end

      # Passwordless sign-in step 1; without a user, any passkey of your site (autofill).
      def primary_options(external_username = nil)
        @http.post("/webauthn/authenticate/primary/options", Util.compact({ "externalUsername" => external_username }))
      end

      # Passwordless sign-in step 2. "success" => true: "requestId" is a CONFIRMED request.
      # "requiresStepUp" => true: start the usual login.request flow instead, with the answer's
      # "correlationId" as its parent_correlation_id. Pass the end user's client_ip and
      # user_agent, and what the page sent (device_risk_request_id, client_signals...), as you
      # would to login.request. Both answers carry "riskLevel", "caseCode" and, for a step-up,
      # "reasons"; "riskScore" is a capped sum of the risk flags' weights, not a probability. A
      # 503 risk_unavailable raises RiskUnavailableError.
      #
      #   r = tq.webauthn.primary_verify(attempt_id, response, client_ip: request.remote_ip, user_agent: request.user_agent)
      #   tq.login.request(r["externalUsername"], parent_correlation_id: r["correlationId"]) if r["requiresStepUp"]
      def primary_verify(attempt_id, response, client_ip: nil, user_agent: nil, device_risk_request_id: nil, device_risk: nil,
                         client_signals: nil, security_changes: nil, context: nil)
        body = { "attemptId" => attempt_id, "response" => response }
        body["clientIp"] = client_ip unless client_ip.to_s.empty?
        body["userAgent"] = user_agent unless user_agent.to_s.empty?
        body.merge!(RiskEvidence.body(device_risk_request_id: device_risk_request_id, device_risk: device_risk,
                                      client_signals: client_signals, security_changes: security_changes, context: context))
        @http.post("/webauthn/authenticate/primary/verify", body)
      end

      def list_credentials(external_username)
        @http.get("/webauthn/credentials", { "externalUsername" => external_username })
      end

      # Scope the deletion to +external_username+ (recommended).
      def delete_credential(credential_record_id, external_username: nil)
        path = "/webauthn/credentials/#{Util.seg(credential_record_id)}"
        path += "?externalUsername=#{Util.seg(external_username)}" if external_username
        @http.delete(path)
      end
    end

    # Offline Sign: QR challenge and typed-code approvals that work with the phone offline.
    class Offline
      ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
      DEVICE_CODE_LENGTH = 10
      # Refusals in the API's error shape ({ code, reason }): the code is the result's "reason",
      # and the API's reason ("action", "risk") its "detail".
      REFUSAL_CODES = [ErrorCodes::PASSKEY_REQUIRED, ErrorCodes::PHONE_NOT_ATTESTED, ErrorCodes::BLOCKED].freeze

      def initialize(http)
        @http = http
      end

      # An offline QR challenge. Always pass +request_id+ when the QR follows a push: a
      # phone-side rejection then kills the QR, and number matching carries over.
      #
      # +qr_format: "compact"+ asks for a smaller QR ("qr" starts with "TQ3:") for terminals and
      # small screens: the same challenge and the same 7-character code, without the location
      # block, so put what the phone should show in +details+ (default "standard", "TQ2.").
      # The answer's "qrFormat" says which format "qr" is. +include_qr_terminal: true+ adds
      # "qrTerminal": the QR drawn with Unicode half blocks (lines separated by "\n"), ready to
      # print in a terminal (nil when it could not be drawn).
      #
      # The QR is a sign-in like a push: pass what the page sent (device_risk_request_id,
      # client_signals, device_risk) and your security_changes and context as you would to
      # login.request; the answer has "caseCode", "reasons" and "riskLevel". Refusals raise
      # APIError: 403 passkey_required (reason "action" or "risk"), phone_not_attested or blocked
      # (reason "action"), and 503 risk_unavailable (RiskUnavailableError).
      # passkey_capable: true when your page can run a passkey ceremony for this sign-in: when the
      # risk check asks for a phishing-resistant approval and the user has a passkey, Touchque then
      # refuses the QR with 403 passkey_required (reason "risk") so the page runs the passkey;
      # without it the QR keeps a number to match. Sent only when true.
      def challenge(external_username, type: "LOGIN", details: nil, client_ip: nil, user_agent: nil,
                    ttl_seconds: nil, include_qr_image: true, request_id: nil, require_number_match: false,
                    qr_format: nil, include_qr_terminal: false, device_risk_request_id: nil, device_risk: nil,
                    client_signals: nil, security_changes: nil, context: nil, passkey_capable: false)
        body = { "externalUsername" => external_username, "type" => type }
        body["details"] = Util.stringify(details) unless details.nil?
        body["clientIp"] = client_ip unless client_ip.nil?
        body["userAgent"] = user_agent unless user_agent.nil?
        body["ttlSeconds"] = ttl_seconds unless ttl_seconds.nil?
        body["includeQrImage"] = false unless include_qr_image
        body["requestId"] = request_id unless request_id.nil?
        body["requireNumberMatch"] = true if require_number_match
        body["qrFormat"] = qr_format unless qr_format.nil?
        body["includeQrTerminal"] = true if include_qr_terminal
        body["passkeyCapable"] = true if passkey_capable == true
        body.merge!(RiskEvidence.body(device_risk_request_id: device_risk_request_id, device_risk: device_risk,
                                      client_signals: client_signals, security_changes: security_changes, context: context))
        @http.post("/offline/challenge", body)
      end

      # The 7-character code from the phone. Never raises for a wrong, expired or used code:
      # check "approved"; "reason" is invalid_code, locked, expired, used, unknown_challenge,
      # request_rejected, too_many_failures, device_not_enrolled, passkey_required,
      # phone_not_attested or blocked. For the last three, "detail" says what lay behind it when
      # the API names it ("action": one of your Touchque Actions, "risk": the risk check) and
      # "caseCode" is the refusal's case code. A 503 risk_unavailable raises RiskUnavailableError.
      def verify(challenge_id, code)
        not_approved_as_result { @http.post("/offline/verify", { "challengeId" => challenge_id, "code" => code }) }
      end

      # The rolling time-based code. Refused for critical action types. Like challenge, it takes
      # the end user's user_agent and the page's evidence (device_risk_request_id,
      # client_signals...) and answers "caseCode", "reasons" and "riskLevel"; a refusal is
      # { "approved" => false, "reason", "detail"? } as for verify. passkey_capable: true when your
      # page can run a passkey ceremony: only then does a passkey the risk check asks for refuse the
      # code (passkey_required, "detail" "risk"). Sent only when true.
      def verify_totp(external_username, code, type: "LOGIN", client_ip: nil, request_id: nil, user_agent: nil,
                      device_risk_request_id: nil, device_risk: nil, client_signals: nil, security_changes: nil, context: nil,
                      passkey_capable: false)
        body = { "externalUsername" => external_username, "code" => code, "type" => type }
        body["clientIp"] = client_ip unless client_ip.nil?
        body["userAgent"] = user_agent unless user_agent.to_s.empty?
        body["requestId"] = request_id unless request_id.nil?
        body["passkeyCapable"] = true if passkey_capable == true
        body.merge!(RiskEvidence.body(device_risk_request_id: device_risk_request_id, device_risk: device_risk,
                                      client_signals: client_signals, security_changes: security_changes, context: context))
        not_approved_as_result { @http.post("/offline/totp/verify", body) }
      end

      # Salted, slow digests of each user's next OUTAGE codes for one scope, for checking typed
      # codes while your server cannot reach Touchque. Outage codes are not the normal time-based
      # code: each scope (an organization, or your own outage server) has its own, the user's phone
      # shows them under the normal code ("<name>: code for when Touchque can't be reached") once a
      # call has named the scope for the user, and verify_totp never accepts them.
      #
      # +scope+ is required: { "id" => ..., "name" => ... } (or symbol keys), id 1-64 characters of
      # a-z, 0-9, ".", "_", "-" (compared in lower case), name 1-80 characters shown on the phone.
      # The answer carries "scope", "digestsPerStep" (1: one digest a step) and "kdf". Check a code
      # with Offline.match_totp_verifier. Fetch again every few minutes from the step you have.
      # A call without a scope is refused with 400 scope_required; quotas are per scope
      # (429 scope_quota_exceeded) and per workspace.
      def totp_verifiers(external_usernames, scope:, from_step: nil, steps: nil)
        scope_id = scope["id"] || scope[:id]
        scope_name = scope["name"] || scope[:name]
        body = { "externalUsernames" => external_usernames.to_a, "scope" => { "id" => scope_id, "name" => scope_name } }
        body["fromStep"] = from_step unless from_step.nil?
        body["steps"] = steps unless steps.nil?
        @http.post("/offline/totp/verifiers", body)
      end

      # The step a typed code belongs to (the current one or one either side), or nil,
      # without calling Touchque. Accept each step once.
      def self.match_totp_verifier(verifiers, user, code, at: nil)
        given = code.to_s.upcase.delete(" \t-")
        return nil unless given.length == 7 && given.chars.all? { |c| ALPHABET.include?(c) }

        step_seconds = verifiers["stepSeconds"].to_i
        length = verifiers.dig("kdf", "length").to_i
        per = verifiers["digestsPerStep"].to_i
        per = 2 if per <= 0
        return nil if step_seconds <= 0 || length <= 0

        salt = Util.b64_decode(user["salt"])
        digests = Util.b64_decode(user["digests"])
        now = (at || Time.now).to_i / step_seconds
        [now, now - 1, now + 1].each do |step|
          next if step < user["fromStep"].to_i || step > verifiers["notAfterStep"].to_i

          i = (step - user["fromStep"].to_i) * per * length
          next if i + per * length > digests.bytesize

          got = OpenSSL::KDF.pbkdf2_hmac(given, salt: salt + ":#{step}", iterations: verifiers.dig("kdf", "iterations").to_i, length: length, hash: "sha256")
          per.times { |k| return step if Util.secure_compare(digests.byteslice(i + k * length, length), got) }
        end
        nil
      end

      # The next offline sign-ins of a person on one device (a laptop, a kiosk, a field tablet) that
      # must sign them in with no network. Ask only right after a sign-in the person approved on the
      # phone at that device itself, never for a remote session.
      #
      # +scope+ is the device: { "id" => ..., "name" => ... } (or symbol keys), id 1-64 characters of
      # a-z, 0-9, ".", "_", "-" starting with a letter or a digit (compared in lower case; one id per
      # device install), name 1-80 characters shown on the phone. +account+ (1-255 characters, shown
      # on the phone) is the account the person signs in to there. +count+ 1-20 slots (default 10),
      # valid +valid_days+ 1-30 days (default 14). The answer has "scope" (id, name, epoch),
      # "account", "validUntil", "codeLength", "kdf" (name, iterations, length) and "slots" (index,
      # salt, digest, qr, qrTerminal): per slot the slow digest of a 10-character code and a QR
      # ("TQ4:") only the person's phone opens; nothing in it can produce a code. Offline, the device
      # shows the lowest unused slot's QR, the person scans it with the Touchque app, approves and
      # types the code (XXXXX-XXXXX); check it with Offline.verify_device_code. Indexes continue
      # from the device's last pack and are never issued twice.
      #
      # Requires the workspace policies offlineSignEnabled and offlineDevicePacksEnabled (403
      # offline_device_packs_disabled); refused under a passkey-only policy (403
      # phishing_resistant_required), for a phone not enrolled for offline sign (409
      # device_not_enrolled_for_offline), for a revoked device (409 scope_revoked) and after 12
      # packs an hour per person and device (429 too_many_packs).
      def issue_device_pack(external_username, scope:, account:, count: nil, valid_days: nil)
        scope_id = scope["id"] || scope[:id]
        scope_name = scope["name"] || scope[:name]
        body = { "externalUsername" => external_username, "scope" => { "id" => scope_id, "name" => scope_name }, "account" => account }
        body["count"] = count unless count.nil?
        body["validDays"] = valid_days unless valid_days.nil?
        @http.post("/offline/device-packs", body)
      end

      # A device's offline sign-ins stop (lost, stolen, reinstalled): it gets no more packs, and the
      # person's phone refuses its codes once it has the list. Without +external_username+, every
      # person's packs on that device. +reason+: up to 64 characters (default "revoked"). The answer
      # is { "revoked" => n }. A reinstalled device needs a new scope id.
      def revoke_device_scope(scope_id, external_username: nil, reason: nil)
        body = { "scopeId" => scope_id }
        body["externalUsername"] = external_username unless external_username.nil?
        body["reason"] = reason unless reason.nil?
        @http.post("/offline/device-packs/revoke", body)
      end

      # The slots a device accepted while it had no network, sent once it is back online: +used+ is
      # 1-100 { "index" => ..., "at" => ... } (or symbol keys; "at" a Time, sent in UTC, or an ISO
      # 8601 string, within the last 60 days). Touchque writes one log row per slot with the time it
      # happened. The answer is { "recorded", "ignored" } (an index never issued or repeated, or a
      # time out of range, is ignored); 404 unknown_scope when the device has no pack for that person.
      def report_device_pack_use(scope_id, external_username, used)
        entries = used.map do |u|
          at = u.key?("at") ? u["at"] : u[:at]
          at = at.getutc.strftime("%Y-%m-%dT%H:%M:%S.%LZ") if at.is_a?(Time)
          { "index" => u["index"] || u[:index], "at" => at }
        end
        @http.post("/offline/device-packs/report", { "scopeId" => scope_id, "externalUsername" => external_username, "used" => entries })
      end

      # A typed offline sign-in code in its canonical form: upper case, without spaces or dashes;
      # nil unless it is exactly 10 characters of the codes' alphabet (A-Z and 2-9 without I and O).
      def self.normalize_device_code(code)
        return nil unless code.is_a?(String)

        given = code.b.delete(" \t\n\r\f\v-").tr("a-z", "A-Z")
        return nil unless given.bytesize == DEVICE_CODE_LENGTH && given.each_char.all? { |c| ALPHABET.include?(c) }

        given.force_encoding(Encoding::UTF_8)
      end

      # An offline sign-in code the way the phone shows it, "XXXXX-XXXXX"; nil unless
      # normalize_device_code accepts it.
      def self.format_device_code(code)
        given = normalize_device_code(code)
        given && "#{given[0, 5]}-#{given[5..]}"
      end

      # Checks the code a person typed against one slot of an offline sign-in pack (the pack's "kdf"
      # and one of its "slots"), on the device and with no network: PBKDF2-SHA256(code, salt || ":"
      # || index, kdf iterations, kdf length) compared in constant time with the slot's digest.
      # Case, spaces and dashes are ignored; anything that is not 10 characters of the codes'
      # alphabet is false without computing the digest, and so is a KDF other than pbkdf2-sha256.
      # Check the lowest unused slot only. The digest takes a moment by design (600,000 iterations).
      def self.verify_device_code(kdf, slot, code)
        given = normalize_device_code(code)
        return false if given.nil? || !kdf.is_a?(Hash) || !slot.is_a?(Hash)

        name = kdf.key?("name") ? kdf["name"] : kdf[:name]
        return false unless name.to_s.empty? || name == "pbkdf2-sha256"

        iterations = kdf["iterations"] || kdf[:iterations]
        length = kdf["length"] || kdf[:length]
        index = slot["index"] || slot[:index]
        return false unless [iterations, length, index].all? { |v| v.is_a?(Integer) && v >= 1 } && iterations <= 0x7fffffff

        salt = (slot["salt"] || slot[:salt]).to_s.unpack1("m0")
        digest = (slot["digest"] || slot[:digest]).to_s.unpack1("m0")
        return false unless digest.bytesize == length

        got = OpenSSL::KDF.pbkdf2_hmac(given, salt: salt + ":#{index}", iterations: iterations, length: length, hash: "sha256")
        Util.secure_compare(got, digest)
      rescue ArgumentError
        false
      end

      private

      def not_approved_as_result
        yield
      rescue APIError => e
        raise if e.status >= 500

        # A refusal in the API's { code, reason } shape: the code is the reason, and the API's
        # reason ("action", "risk") says what lay behind it.
        code = REFUSAL_CODES.include?(e.code) ? e.code : nil
        reason = e.reason.to_s.empty? ? nil : e.reason
        out = { "approved" => false, "reason" => code || reason || e.code || e.error, "attemptsLeft" => e.attempts_left }
        # POST /offline/totp/verify names what refused the code in "blockedBy".
        blocked_by = e.data.is_a?(Hash) ? e.data["blockedBy"] : nil
        if blocked_by.is_a?(String) && !blocked_by.empty?
          out["detail"] = blocked_by
        elsif code && reason && reason != code
          out["detail"] = reason
        end
        out["caseCode"] = e.case_code if e.case_code
        out
      end
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/rails/guard.rb — require_touchque "ACTION" in a Rails controller
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  module Rails
    # One line per protected action:
    #
    #   class TransfersController < ApplicationController
    #     include Touchque::Rails::Guard
    #     require_touchque "SEND_MONEY", only: :create,
    #                      details: -> { { "Amount" => params.require(:amount), "To" => params.require(:to) } }
    #
    #     def create
    #       touchque_approval # the approval, once the user approved on their phone
    #     end
    #   end
    #
    # Until the user approves this answers 202 {"touchque": step, "token": "..."}; your page
    # shows the step and sends the same request again with header X-Touchque-Token (the
    # @touchque/web loop). Once approved the action runs ONCE. Refusals answer 403 / 408 /
    # 423 / 429 with Retry-After. Options: user: (default: current_user's email, id or
    # username; for your login action, whoever just passed your password check), details:,
    # reference_id:, context: (procs run in the controller, or method names),
    # silent_sign_in: (true or { max_age_seconds: }), enroll:, error_body:, and
    # before_action's only: / except: / if: / unless:.
    #
    # Every answer of 400 and above carries X-Touchque-State (and X-Touchque-Reason when the
    # step has a reason).
    #
    # The page's Device risk identification is forwarded by itself: params[:touchque_request_id]
    # (the field the Device risk tag fills, in a form or a JSON body) first, then the
    # X-Touchque-Device header (@touchque/web sends it), as it came, on a new attempt (the push
    # and the silent check; polls send nothing). device_risk: false forwards nothing; a proc run
    # in the controller, or a method name, is your own source. device_risk_required: true (this
    # action's pages always carry the tag) sends a request without one as "" (measured only).
    # passkey_capable: true when your page runs the passkey step (@touchque/web with the Rack
    # relay mounted): when the risk check asks for a phishing-resistant approval and the user has
    # a passkey, the step is the passkey instead of a push.
    #
    # error_body: your own error shape for every answer of 400 and above (never a 202 step,
    # never an approval): a proc run in the controller, or a method name, given the refusal
    # ({ status:, code:, message:, touchque: }, with a copy of the step). What it encodes to
    # decides: a JSON object (a Hash, Struct, Data...) is sent with "touchque" set to the
    # step; anything else as it is. Status and headers stay; one that raises, or a result
    # that cannot be encoded, is logged and the default body sent.
    #
    #   require_touchque "SEND_MONEY", error_body: ->(r) { { message: r[:message], code: r[:code] } }
    #
    # Touchque.client is built on the first request: without TQ_API_KEY / TQ_API_SECRET the
    # action answers 500 misconfigured (401 without a signed-in user) and never runs.
    # enroll: false: a user with no phone gets 202 {"touchque": {"state": "enroll",
    # "reason": "enrollment_off"}} instead of the linking QR.
    module Guard
      def self.included(base)
        base.extend(ClassMethods)
      end

      module ClassMethods
        def require_touchque(action, user: nil, details: nil, reference_id: nil, context: nil, silent_sign_in: false, enroll: true,
                             error_body: nil, device_risk: nil, device_risk_required: false, passkey_capable: false, **filter_options)
          Touchque::Guard.assert_silent_sign_in!(silent_sign_in, "require_touchque")
          unless error_body.nil? || error_body.is_a?(Symbol) || error_body.respond_to?(:call)
            raise ArgumentError, "require_touchque: error_body must be a proc, a method name or respond to call."
          end
          unless device_risk.nil? || device_risk == false || device_risk.is_a?(Symbol) || device_risk.respond_to?(:call)
            raise ArgumentError, "require_touchque: device_risk must be false, a proc or a method name."
          end

          options = { user: user, details: details, reference_id: reference_id, context: context, silent_sign_in: silent_sign_in,
                      enroll: enroll, error_body: error_body, device_risk: device_risk, device_risk_required: device_risk_required == true,
                      passkey_capable: passkey_capable == true }
          before_action(**filter_options) { touchque_guard!(action, options) }
        end
      end

      # The approval of this request (set by require_touchque), or nil.
      def touchque_approval
        request.env["touchque.approval"]
      end

      private

      def touchque_guard!(action, options)
        user = touchque_value(options[:user]) || touchque_default_user
        client = Touchque::Guard.default_client
        result = if client.nil?
                   # No client (TQ_API_KEY / TQ_API_SECRET missing): an answer, never an exception.
                   user.to_s.empty? ? Touchque::Guard.unauthenticated : Touchque::Guard.misconfigured
                 else
                   header = ->(name) { request.headers[name] }
                   input = Touchque::Guard.input_from_headers(header)
                   silent = options[:silent_sign_in]
                   Touchque::Guard.run(
                     client, user, action,
                     details: touchque_value(options[:details]), reference_id: touchque_value(options[:reference_id]),
                     ip: request.remote_ip, user_agent: request.user_agent, token: input[:token], offline: input[:offline],
                     code: input[:code], code_type: input[:code_type], enroll: options[:enroll],
                     browser_proof: Touchque::Guard.silent_on?(silent) ? header.call(Touchque::Guard::BROWSER_HEADER) : nil,
                     silent_sign_in: silent, context: touchque_value(options[:context]),
                     device_risk: Touchque::Guard.device_risk_input(
                       options[:device_risk], options[:device_risk_required],
                       -> { [Touchque::Guard.device_risk_field(params), input[:device_risk]] },
                       call: ->(source) { source.is_a?(Proc) || source.is_a?(Symbol) ? touchque_value(source) : source.call(request) }
                     ),
                     passkey_capable: options[:passkey_capable]
                   )
                 end
        if result[:approved]
          request.env["touchque.approval"] = result[:approved]
          return
        end
        touchque_render(result, options[:error_body])
      end

      # Renders a guard result that is not an approval as Touchque::Guard.response gives it
      # (render sets the JSON content type).
      def touchque_render(result, error_body)
        status, headers, body = Touchque::Guard.response(result, error_body: touchque_error_body(error_body))
        headers.each { |name, value| response.headers[name] = value unless name == "content-type" }
        render json: body, status: status
      end

      # error_body as a callable for Touchque::Guard.response: a proc runs in the controller,
      # a Symbol names one of its methods.
      def touchque_error_body(error_body)
        return nil if error_body.nil?

        lambda do |refusal|
          case error_body
          when Proc then instance_exec(refusal, &error_body)
          when Symbol then send(error_body, refusal)
          else error_body.call(refusal)
          end
        end
      end

      def touchque_value(option)
        case option
        when Proc then instance_exec(&option)
        when Symbol then send(option)
        else option
        end
      end

      # The signed-in user: current_user's email, id or username.
      def touchque_default_user
        user = respond_to?(:current_user, true) ? send(:current_user) : nil
        return nil unless user

        %i[email id username].each do |m|
          value = user.respond_to?(m) ? user.public_send(m) : nil
          return value.to_s unless value.nil? || value.to_s.empty?
        end
        nil
      end
    end

    # Verified webhooks in a controller:
    #
    #   class TouchqueWebhooksController < ActionController::API
    #     include Touchque::Rails::Webhook
    #     verify_touchque_webhook
    #
    #     def create
    #       EndSession.call(touchque_webhook["requestId"]) if touchque_webhook["event"] == Touchque::Resources::Webhook::EVENT_APPROVAL_REVOKED
    #       head :ok
    #     end
    #   end
    #
    # A bad signature or an old timestamp answers 401 before your action; a replay of a
    # delivery already accepted answers 200 without running it again (Touchque.replay_cache:
    # in-process by default; set one over Redis when you run several processes).
    module Webhook
      def self.included(base)
        base.extend(ClassMethods)
        base.skip_forgery_protection if base.respond_to?(:skip_forgery_protection)
      end

      module ClassMethods
        def verify_touchque_webhook(tolerance_seconds: Touchque::Resources::Webhook::DEFAULT_TOLERANCE_SECONDS, **filter_options)
          before_action(**filter_options) { touchque_verify_webhook!(tolerance_seconds) }
        end
      end

      # The verified payload of this request.
      def touchque_webhook
        @touchque_webhook
      end

      private

      def touchque_verify_webhook!(tolerance_seconds)
        @touchque_webhook = Touchque.client.webhook.verify(request.raw_post, request.headers["x-signature"],
                                                           tolerance_seconds: tolerance_seconds, replay_cache: Touchque.replay_cache)
      rescue Touchque::WebhookReplayError
        render json: { received: true, duplicate: true }, status: :ok
      rescue Touchque::WebhookSignatureError
        render json: { error: "invalid_signature" }, status: :unauthorized
      end
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/relay.rb — the relay routes @touchque/web calls (public part)
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  # What the relay wants sent back: a status, a JSON body and headers. +on_authenticated+
  # receives the pending success response and may change it (e.g. add a Set-Cookie);
  # the handler sets the body afterwards.
  class RelayResponse
    attr_accessor :status, :body
    attr_reader :headers

    def initialize(status = 200, body = {})
      @status = status
      @body = body
      @headers = []
    end

    # Sets a header, replacing any value it had.
    def set_header(name, value)
      @headers.reject! { |(n, _)| n.casecmp?(name) }
      @headers << [name, value.to_s]
      self
    end

    # Adds a header value, keeping existing ones (several Set-Cookie).
    def add_header(name, value)
      @headers << [name, value.to_s]
      self
    end

    def header(name)
      @headers.find { |(n, _)| n.casecmp?(name) }&.last
    end

    def to_json(*)
      Util.json(@body)
    end
  end

  # Counters for the relay's rate limits. +hit+ must atomically count one hit for +key+
  # in its fixed window and return [count, reset_at_ms]. Several processes (Puma
  # clusters, several hosts): implement it over Redis (INCR + PEXPIRE, then PTTL).
  class MemoryRateLimitStore
    def initialize(max_entries: 50_000)
      @max_entries = [max_entries, 2].max
      @entries = {}
      @lock = Mutex.new
    end

    def hit(key, window_ms, now_ms)
      @lock.synchronize do
        count, reset_at = @entries[key]
        if count.nil? || reset_at <= now_ms
          prune(now_ms) if count.nil? && @entries.size >= @max_entries
          count = 0
          reset_at = now_ms + window_ms
        end
        @entries[key] = [count + 1, reset_at]
      end
    end

    # ... private route handlers omitted
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/rack/relay.rb — mount Touchque::Rack::Relay.new(...) => "/touchque"
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

require "rack"

module Touchque
  module Rack
    # The relay as a Rack app: mount it wherever your frontend (@touchque/web) expects it.
    #
    #   # Rails, config/routes.rb
    #   mount Touchque::Rack::Relay.new(
    #     get_user_id: ->(req) { req.session["user_email"] },
    #     get_login_user: ->(req) { req.session["password_verified_user"] },
    #     on_authenticated: ->(req, response, info) { req.session["user_email"] = info["externalUsername"] }
    #   ) => "/touchque"
    #
    #   # Sinatra / plain Rack
    #   map("/touchque") { run Touchque::Rack::Relay.new(get_user_id: ->(req) { req.session["user"] }) }
    #
    # The callbacks get the Rack::Request (its session is the app's session). The client IP
    # is Rack::Request#ip: configure trusted proxies when you run behind a load balancer.
    # See Touchque::RelayHandler for the routes and options.
    class Relay
      MAX_BODY_BYTES = 64 * 1024

      def initialize(client: nil, **options)
        @client = client
        @options = options
        @handler = nil
        @lock = Mutex.new
      end

      def call(env)
        req = ::Rack::Request.new(env)
        body = {}
        if req.post? && req.media_type == "application/json"
          raw = req.body&.read(MAX_BODY_BYTES + 1).to_s
          return json(413, { "error" => "body_too_large" }) if raw.bytesize > MAX_BODY_BYTES

          parsed = raw.empty? ? {} : Util.parse_json(raw)
          return json(400, { "error" => "invalid_json" }) if parsed.nil?

          body = parsed.is_a?(Hash) ? parsed : {}
        end
        res = handler.handle(
          method: req.request_method, path: req.path_info, body: body, ip: req.ip.to_s, user_agent: req.user_agent,
          header: ->(name) { env["HTTP_#{name.upcase.tr("-", "_")}"] }, request: req
        )
        return json(404, { "error" => "not_found" }) unless res

        headers = {}
        res.headers.each do |(name, value)|
          key = name.downcase
          headers[key] = headers.key?(key) ? join(headers[key], value) : value
        end
        json(res.status, res.body, headers)
      end

      private

      # Built on the first request, so Touchque.client can be configured after the routes load.
      def handler
        @handler || @lock.synchronize { @handler ||= RelayHandler.new(@client || Touchque.client, **@options) }
      end

      def join(previous, value)
        # Rack 3 takes several values as an Array; Rack 2 as lines.
        ::Rack.release.to_f >= 3 ? Array(previous) + [value] : "#{previous}\n#{value}"
      end

      def json(status, body, headers = {})
        [status, { "content-type" => "application/json; charset=utf-8" }.merge(headers), [Util.json(body)]]
      end
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/cross_app_access.rb — Cross App Access: ID-JAG, DPoP binding
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

require "json"
require "net/http"
require "strscan"
require "uri"

module Touchque
  # A refused ID-JAG or exchange (Cross App Access). +error+ is the OAuth error: invalid_grant
  # for a bad ID-JAG. From a token endpoint: for any answer but 2xx (a redirect too: it is never
  # followed), the "error" of its JSON body when that is RFC 6749 error characters, else
  # server_error; invalid_response for a 2xx answer that is not what was asked for; and
  # temporarily_unavailable when it could not be reached or its answer read (no +status+;
  # +cause+ is the Touchque::NetworkError, or the error of a body that does not decompress).
  # +status+: the HTTP status of the answer. +dpop_nonce+: the latest valid DPoP-Nonce the
  # token endpoint sent during the call (RFC 9449 section 8): the retry answer's when it has
  # one, else the first answer's; nil when it sent no valid one. For a retry by hand:
  # CrossAppAccess.id_jag_dpop_proof(key, url, nonce: e.dpop_nonce).
  class IdJagError < Error
    attr_reader :error, :status, :dpop_nonce

    def initialize(error, message, status = nil, dpop_nonce: nil)
      @error = error
      @status = status
      @dpop_nonce = dpop_nonce
      super(message)
    end
  end

  # A DPoP key (RFC 9449, P-256) that binds an ID-JAG to its holder; keep it in this process.
  # Make one with Touchque::CrossAppAccess.create_id_jag_dpop_key.
  class IdJagDpopKey
    # +thumbprint+: the RFC 7638 thumbprint, the ID-JAG's cnf.jkt.
    attr_reader :public_jwk, :thumbprint

    def initialize(signing_key)
      @signing_key = signing_key
      @public_jwk = signing_key.public_jwk
      @thumbprint = AgentKeys.thumbprint(@public_jwk)
    end

    # A compact JWS signed with this key ("alg" ES256 is added to the header).
    def jws(header, payload)
      @signing_key.jws(header, payload)
    end

    def inspect
      "#<Touchque::IdJagDpopKey thumbprint=#{@thumbprint}>"
    end
  end

  # Cross App Access: Identity Assertion JWT Authorization Grants (ID-JAG,
  # draft-ietf-oauth-identity-assertion-authz-grant, an open standard). An
  # organization's identity provider (Touchque SSO) decides which of its apps may reach
  # which other service for its members; the app trades a member's ID token for an
  # ID-JAG there, then the ID-JAG for an access token at the other service's
  # authorization server, with no consent screen per member. Your own authorization
  # server takes them with IdJagVerifier.
  #
  #   jag = Touchque::CrossAppAccess.request_id_jag(issuer: "https://sso.touchque.com", client_id: id, client_secret: secret,
  #                                                 id_token: id_token, audience: "https://auth.files.example")
  #   tokens = Touchque::CrossAppAccess.redeem_id_jag(token_endpoint: "https://auth.files.example/token", client_id: "acme",
  #                                                   client_secret: files_secret, assertion: jag["assertion"])
  #
  # Sender-constrained with DPoP (RFC 9449), optional: give the same key to both calls. The
  # ID-JAG is then bound to it (cnf.jkt) and is useless to anyone who copies it without the key.
  # A token endpoint that asks for a nonce (use_dpop_nonce with a valid DPoP-Nonce header) gets
  # the same request once more, with a new proof that carries it. A DPoP-bound access token goes
  # to the resource with a proof for that method and URL that carries the token's hash (ath).
  #
  #   dpop_key = Touchque::CrossAppAccess.create_id_jag_dpop_key
  #   jag = Touchque::CrossAppAccess.request_id_jag(..., dpop_key: dpop_key)   # jag["dpop_bound"]
  #   tokens = Touchque::CrossAppAccess.redeem_id_jag(..., assertion: jag["assertion"], dpop_key: dpop_key)
  #   headers = { "Authorization" => "DPoP #{tokens["access_token"]}",
  #               "DPoP" => Touchque::CrossAppAccess.id_jag_dpop_proof(dpop_key, url, method: "GET", access_token: tokens["access_token"]) }
  module CrossAppAccess
    ID_JAG_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id-jag"
    ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token"
    TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange"
    JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer"

    # RFC 9449 section 8.1: DPoP-Nonce = 1*NQCHAR (printable ASCII except space, " and \).
    NONCE_SYNTAX = /\A[\x21\x23-\x5B\x5D-\x7E]++\z/
    # A proof's method: an RFC 9110 token (1*tchar, section 5.6.2), or nothing, with only ASCII
    # whitespace around it (space, tab, LF, VT, FF, CR; not NUL). Possessive: one pass.
    METHOD_SYNTAX = /\A[\x20\x09-\x0D]*+([!#$%&'*+\-.^_`|~0-9A-Za-z]*+)[\x20\x09-\x0D]*+\z/
    # RFC 6749 section 5.2: an error code is 1*( %x20-21 / %x23-5B / %x5D-7E ); at most 128 here.
    ERROR_SYNTAX = /\A[\x20\x21\x23-\x5B\x5D-\x7E]{1,128}\z/
    # WWW-Authenticate pieces (RFC 9110 section 11.6.1), each matched once where the scanner stands,
    # with possessive quantifiers: they never backtrack, so a long header costs linear time.
    CHALLENGE_SPACE = /[ \t]++/
    CHALLENGE_TOKEN = /[!#$%&'*+\-.^_`|~0-9A-Za-z]++/
    CHALLENGE_QUOTED = /"((?:[^"\\]++|\\.)*+)"/m
    # The rest of a list element that is not read (token68, a malformed piece): up to the next
    # comma outside a quoted string.
    CHALLENGE_REST = /(?:[^",]++|"(?:[^"\\]++|\\.)*+"?)*+/m
    # What a token endpoint's POST raises when no answer came or none could be read: the
    # transport's NetworkError (refused, reset, DNS, timeout, a malformed answer, a body cut
    # short or over 10 MB), or a compressed body that does not decompress.
    UNREADABLE_ANSWER = [NetworkError, *(defined?(Zlib::Error) ? [Zlib::Error] : [])].freeze
    private_constant :NONCE_SYNTAX, :METHOD_SYNTAX, :ERROR_SYNTAX, :CHALLENGE_SPACE, :CHALLENGE_TOKEN, :CHALLENGE_QUOTED,
                     :CHALLENGE_REST, :UNREADABLE_ANSWER

    module_function

    # A fresh DPoP key for request_id_jag and redeem_id_jag.
    def create_id_jag_dpop_key
      IdJagDpopKey.new(SigningKey.new_es256)
    end

    # A DPoP proof (RFC 9449) for one request to +url+ with +key+: a POST to a token endpoint by
    # default. For a call to the resource, give its +method+ (the ASCII whitespace around it
    # trimmed, sent upper-case; empty means POST) and the DPoP-bound +access_token+ it carries
    # (ath, the token's SHA-256); +nonce+: the server's DPoP-Nonce, put in as given (the server
    # judges it). An empty +access_token+ or +nonce+ is left out. The header's jwk is the key's
    # public part only (kty, crv, x, y). htu is +url+ with scheme and host lowercased, the default
    # port dropped, "/" for an empty path, the path as given (dot segments and percent-encoding
    # are not changed), and no userinfo, query or fragment. ConfigError for a URL that is not
    # absolute http(s), a method that is not an HTTP token (RFC 9110) once trimmed, a nonce that
    # is not UTF-8 text, or a key that is not a P-256 key.
    def id_jag_dpop_proof(key, url, method: "POST", access_token: nil, nonce: nil)
      jwk = dpop_jwk(key)
      claims = { "htm" => dpop_htm(method), "htu" => dpop_htu(url), "iat" => Util.now, "jti" => Util.random_hex(16) }
      claims["ath"] = AgentKeys.access_token_hash(access_token.to_s) unless access_token.to_s.empty?
      value = nonce_claim(nonce)
      claims["nonce"] = value if value
      key.jws({ "typ" => "dpop+jwt", "jwk" => jwk }, claims)
    end

    # The proof header's jwk, rebuilt from +key+ as exactly kty, crv, x and y: no other member
    # of whatever key object it is (never d) goes along.
    def dpop_jwk(key)
      pub = key.respond_to?(:public_jwk) && key.respond_to?(:jws) ? Util.stringify(key.public_jwk) : nil
      unless pub.is_a?(Hash) && pub["kty"] == "EC" && pub["crv"] == "P-256" && [pub["x"], pub["y"]].all? { |v| v.is_a?(String) && !v.empty? }
        raise ConfigError, "a DPoP proof needs a P-256 key from Touchque::CrossAppAccess.create_id_jag_dpop_key"
      end

      { "kty" => "EC", "crv" => "P-256", "x" => pub["x"], "y" => pub["y"] }
    end

    # The proof's htm: +method+ without the ASCII whitespace around it (space, tab, LF, VT, FF,
    # CR; NUL and other characters stay, and are not an HTTP token), upper-cased; POST when that
    # leaves nothing.
    def dpop_htm(method)
      token = method.to_s.b[METHOD_SYNTAX, 1]
      raise ConfigError, "a DPoP proof's method must be an HTTP method such as GET or POST: #{method.inspect}" unless token
      return "POST" if token.empty?

      token.upcase.force_encoding(Encoding::UTF_8)
    end

    # A DPoP proof's htu for +url+: scheme://host[:port]/path with scheme and host lowercased,
    # the default port dropped, "/" for an empty path, the path as given (dot segments and
    # percent-encoding are not changed), and no userinfo, query or fragment.
    def dpop_htu(url)
      uri = URI.parse(url.to_s)
      raise URI::InvalidURIError unless %w[http https].include?(uri.scheme.to_s.downcase) && !uri.host.to_s.empty?

      "#{uri.scheme.downcase}://#{uri.host.downcase}#{uri.port == uri.default_port ? "" : ":#{uri.port}"}#{uri.path.empty? ? "/" : uri.path}"
    rescue URI::InvalidURIError, EncodingError
      shown = url.to_s
      raise ConfigError, "a DPoP proof needs an absolute http(s) URL: #{shown.encoding.ascii_compatible? ? shown : shown.inspect}"
    end

    # +value+ as a DPoP nonce (1*NQCHAR, RFC 9449 section 8.1) in UTF-8, or nil when it is not one:
    # the check on a server's DPoP-Nonce header before the SDK retries with it.
    def nonce_value(value)
      bytes = value.to_s.b
      bytes.match?(NONCE_SYNTAX) ? bytes.force_encoding(Encoding::UTF_8) : nil
    end

    # The nonce claim for a +nonce+ the caller gives: as given, not checked against the
    # DPoP-Nonce syntax; nil when empty. It must be UTF-8 text (JSON carries nothing else): a
    # binary String is read as UTF-8, another encoding converted.
    def nonce_claim(nonce)
      text = nonce.to_s
      return nil if text.empty?

      text = begin
        text.encoding == Encoding::BINARY ? text.dup.force_encoding(Encoding::UTF_8) : text.encode(Encoding::UTF_8)
      rescue EncodingError
        nil
      end
      raise ConfigError, "a DPoP nonce must be UTF-8 text" unless text&.valid_encoding?

      text
    end

    # https, or http on this machine (tests).
    def safe_url?(url)
      u = URI.parse(url.to_s)
      u.scheme == "https" || (u.scheme == "http" && %w[localhost 127.0.0.1 ::1 [::1]].include?(u.host))
    rescue URI::InvalidURIError
      false
    end

    def get_json(url)
      status, text, = Transport.call("GET", url, timeout: 5)
      raise "#{url} answered #{status}" if status >= 400

      Util.parse_json(text) || {}
    end

    # The identity provider's OpenID configuration, checked against its issuer.
    def discover(issuer, fetch = method(:get_json))
      meta = fetch.call("#{issuer.chomp("/")}/.well-known/openid-configuration")
      raise ConfigError, "the identity provider's metadata does not match its issuer" unless meta["issuer"] == issuer

      meta
    end

    # A form POST to a token endpoint: the JSON object of its 2xx answer, or IdJagError. With
    # +dpop_key+ every try carries a fresh proof, and a server that asks for a nonce (RFC 9449
    # section 8) gets the same request once more with a proof that carries it; never a third time.
    def post_form(url, fields, basic = nil, dpop_key = nil)
      token_request(url, fields, basic, dpop_key)[0]
    end

    # post_form, also giving the latest valid DPoP-Nonce the server sent: [answer, nonce or nil].
    # The retry happens only for one valid nonce; a missing, empty, invalid or conflicting
    # DPoP-Nonce header leaves the refusal as it is. Only a 2xx answer is a success, and only
    # with a JSON object (else invalid_response); no answer, or none that could be read, on either
    # try is temporarily_unavailable. Every IdJagError raised here carries the latest valid nonce
    # any answer of the call sent.
    def token_request(url, fields, basic, dpop_key)
      raise ConfigError, "#{url} must be an https URL" unless safe_url?(url)

      headers = { "Content-Type" => "application/x-www-form-urlencoded" }
      if basic
        raw = "#{URI.encode_www_form_component(basic[0]).gsub("+", "%20")}:#{URI.encode_www_form_component(basic[1]).gsub("+", "%20")}"
        headers["Authorization"] = "Basic #{[raw].pack("m0")}"
      end
      body = Transport.form(fields)
      nonce = nil
      attempt = lambda do |proof_nonce|
        headers["DPoP"] = id_jag_dpop_proof(dpop_key, url, nonce: proof_nonce) if dpop_key
        status, text, res = begin
          # A body shorter than its Content-Length is an error here, not what arrived.
          Transport.call("POST", url, headers: headers, body: body, timeout: 10, ignore_eof: false)
        rescue *UNREADABLE_ANSWER => e
          # Raised while rescuing, so +cause+ is e.
          raise IdJagError.new("temporarily_unavailable", "#{url} could not be reached or its answer read: #{e.message}", nil,
                               dpop_nonce: nonce)
        end
        nonce = dpop_nonce_of(res) || nonce
        [status, answer_json(text), res]
      end
      status, data, res = attempt.call(nil)
      status, data, = attempt.call(nonce) if dpop_key && nonce && use_dpop_nonce?(status, data, res)
      unless (200..299).cover?(status)
        answer = data.is_a?(Hash) ? data : {}
        raise IdJagError.new(error_code(answer), (answer["error_description"] || "#{url} answered #{status}").to_s, status, dpop_nonce: nonce)
      end
      raise IdJagError.new("invalid_response", "#{url} answered #{status} without a JSON object", status, dpop_nonce: nonce) unless data.is_a?(Hash)

      [data, nonce]
    end

    # A token endpoint's answer body as JSON: the value (any JSON type), or nil when it is not
    # JSON. Bytes that are not UTF-8 read as U+FFFD, so no body raises here.
    def answer_json(text)
      JSON.parse(text.to_s.dup.force_encoding(Encoding::UTF_8).scrub)
    rescue JSON::ParserError
      nil
    end

    # A refusal's OAuth error: the body's "error" when it is 1 to 128 RFC 6749 error characters
    # (printable ASCII except " and \), else server_error. Never taken from WWW-Authenticate.
    def error_code(data)
      code = data["error"]
      code.is_a?(String) && code.b.match?(ERROR_SYNTAX) ? code : "server_error"
    end

    # Every value of the answer's header +name+, one per field line.
    def header_values(res, name)
      res.respond_to?(:get_fields) ? Array(res.get_fields(name)) : []
    end

    # The answer's DPoP-Nonce (RFC 9449 section 8) when it is one valid value: nil when the header
    # is missing, empty, not 1*NQCHAR, or repeated with different values.
    def dpop_nonce_of(res)
      values = header_values(res, "DPoP-Nonce").uniq
      values.length == 1 ? nonce_value(values[0]) : nil
    end

    # Whether a token endpoint's answer asks for a nonce in the proof (RFC 9449 section 8): 400 or
    # 401 with error use_dpop_nonce in its JSON body, or 401 with it in a DPoP challenge.
    def use_dpop_nonce?(status, data, res)
      return false unless [400, 401].include?(status)
      return true if data.is_a?(Hash) && data["error"] == "use_dpop_nonce"

      status == 401 && header_values(res, "WWW-Authenticate").any? { |field| dpop_nonce_challenge?(field) }
    end

    # Whether one WWW-Authenticate field value holds a DPoP challenge with error use_dpop_nonce
    # (RFC 9449 section 9). Challenges and their auth-params as RFC 9110 section 11.6.1 writes
    # them; a parameter belongs to the challenge before it, and a malformed list element is
    # skipped. One pass over the bytes with patterns that never backtrack: linear time, and no
    # exception for any input.
    def dpop_nonce_challenge?(field)
      s = StringScanner.new(field.to_s.b)
      scheme = nil
      after_scheme = false # an auth-scheme and spaces just read: a token68 may follow
      until s.eos?
        next if s.skip(CHALLENGE_SPACE)

        if s.skip(/,/)
          after_scheme = false
          next
        end
        token = s.scan(CHALLENGE_TOKEN)
        unless token
          s.skip(CHALLENGE_REST)
          next
        end
        s.skip(CHALLENGE_SPACE)
        if s.skip(/=/)
          s.skip(CHALLENGE_SPACE)
          value = s.scan(CHALLENGE_QUOTED) ? s[1].gsub(/\\(.)/m, "\\1") : s.scan(CHALLENGE_TOKEN)
          s.skip(CHALLENGE_SPACE)
          if value && (s.eos? || s.check(/,/))
            return true if scheme&.casecmp?("DPoP") && token.casecmp?("error") && value == "use_dpop_nonce"
          else
            s.skip(CHALLENGE_REST)
          end
          after_scheme = false
        elsif after_scheme
          s.skip(CHALLENGE_REST)
          after_scheme = false
        else
          scheme = token
          after_scheme = true
        end
      end
      false
    end

    def scope_text(scope)
      scope.is_a?(Array) ? scope.join(" ") : scope
    end

    # Trades a member's ID token for an ID-JAG at the identity provider (token exchange,
    # client_secret_basic): { "assertion", "expires_in", "scope" }. With +dpop_key+ the ID-JAG is bound
    # to that key (redeem it with the same key) and "dpop_bound" says whether the returned ID-JAG
    # carries its thumbprint. IdJagError when the token endpoint refuses (any status but 2xx),
    # answers no ID-JAG (invalid_response) or cannot be reached (temporarily_unavailable).
    def request_id_jag(client_id:, client_secret:, id_token:, audience:, issuer: nil, token_endpoint: nil, resource: nil, scope: nil,
                       dpop_key: nil)
      unless token_endpoint
        raise ConfigError, "request_id_jag needs issuer or token_endpoint" if issuer.to_s.empty?

        token_endpoint = discover(issuer)["token_endpoint"]
        raise ConfigError, "the identity provider names no token_endpoint" unless token_endpoint.is_a?(String)
      end
      data, nonce = token_request(token_endpoint, {
                                    "grant_type" => TOKEN_EXCHANGE_GRANT, "requested_token_type" => ID_JAG_TOKEN_TYPE,
                                    "subject_token" => id_token, "subject_token_type" => ID_TOKEN_TYPE,
                                    "audience" => audience, "resource" => resource, "scope" => scope_text(scope)
                                  }, [client_id, client_secret], dpop_key)
      unless data["issued_token_type"] == ID_JAG_TOKEN_TYPE && data["access_token"].is_a?(String)
        raise IdJagError.new("invalid_response", "the identity provider did not answer with an ID-JAG", nil, dpop_nonce: nonce)
      end

      out = { "assertion" => data["access_token"], "expires_in" => data["expires_in"], "scope" => data["scope"] }
      if dpop_key
        # An identity provider without DPoP support ignores the proof: say so instead of guessing.
        cnf = JWS.split(data["access_token"])&.[](1)&.[]("cnf")
        out["dpop_bound"] = cnf.is_a?(Hash) && cnf["jkt"].is_a?(String) && cnf["jkt"] == dpop_key.thumbprint
      end
      out
    end

    # Trades an ID-JAG for an access token at the other service's authorization server (jwt-bearer):
    # the JSON object of its 2xx answer. With +dpop_key+ (the key the ID-JAG is bound to) a DPoP
    # proof goes along; the access token is then DPoP-bound too: send it as
    # "Authorization: DPoP <token>" with id_jag_dpop_proof(dpop_key, url, method:, access_token:) on
    # each call. IdJagError as for request_id_jag; a 2xx answer that is not a JSON object is
    # invalid_response.
    def redeem_id_jag(token_endpoint:, client_id:, assertion:, client_secret: nil, resource: nil, scope: nil, dpop_key: nil)
      fields = { "grant_type" => JWT_BEARER_GRANT, "assertion" => assertion, "resource" => resource, "scope" => scope_text(scope) }
      fields["client_id"] = client_id if client_secret.to_s.empty?
      post_form(token_endpoint, fields, client_secret.to_s.empty? ? nil : [client_id, client_secret], dpop_key)
    end

    # Helpers of id_jag_dpop_proof, request_id_jag and redeem_id_jag, not part of the API.
    private_class_method :dpop_jwk, :dpop_htm, :dpop_htu, :nonce_value, :nonce_claim, :token_request, :answer_json, :error_code,
                         :header_values, :dpop_nonce_of, :use_dpop_nonce?, :dpop_nonce_challenge?
  end

  # Your authorization server, taking ID-JAGs from an organization's identity provider:
  # checks the one an authenticated client presents (jwt-bearer grant) and uses it once. Build it
  # once, at boot, not per request: the jtis it took and the identity provider's keys live in it.
  #
  #   verifier = Touchque::IdJagVerifier.new(issuer: "https://sso.touchque.com", audience: "https://auth.files.example")
  #   claims = verifier.verify(params[:assertion], client_id: authenticated_client_id)
  #
  # An authorization server that checks DPoP proofs passes the proof key's thumbprint; a bound
  # ID-JAG without it is refused. Check the proof (typ dpop+jwt, signature, htm, htu, iat, jti,
  # and the nonce when you require one) before verify: verify uses up the ID-JAG's jti.
  #
  #   claims = verifier.verify(params[:assertion], client_id: authenticated_client_id, dpop_jkt: proof_jkt)
  #
  # +first_use+ (a callable jti, exp → true when new) lets several processes share a
  # store such as Redis SET NX; memory in this process by default.
  class IdJagVerifier
    def initialize(issuer:, audience:, jwks_uri: nil, clock_skew: 60, first_use: nil, fetch: nil)
      if issuer.to_s.empty? || audience.to_s.empty?
        raise ConfigError, "IdJagVerifier needs issuer (the identity provider) and audience (your authorization server's issuer)"
      end

      @issuer = issuer
      @audience = audience
      @jwks_uri = jwks_uri
      @skew = clock_skew
      @first_use = first_use || method(:remember_once)
      @fetch = fetch || CrossAppAccess.method(:get_json)
      @keys = {}
      @keys_at = 0
      @tried_at = 0
      @seen = {}
      @lock = Mutex.new
    end

    # The ID-JAG, checked and used once: its claims, or IdJagError (error invalid_grant).
    # +dpop_jkt+: the thumbprint of the DPoP proof you verified on this request, if any; an
    # ID-JAG bound to a key (cnf.jkt) is refused without a matching one.
    def verify(assertion, client_id:, dpop_jkt: nil)
      bad = ->(message) { IdJagError.new("invalid_grant", message) }
      parts = JWS.split(assertion)
      raise bad.call("assertion is not a JWT") unless parts

      head, c, input, sig = parts
      raise bad.call("not an ID-JAG (typ oauth-id-jag+jwt)") unless head["typ"] == "oauth-id-jag+jwt"
      raise bad.call("unsupported signature") unless %w[RS256 ES256 EdDSA].include?(head["alg"]) && head["kid"].is_a?(String)

      key = begin
        key_for(head["kid"])
      rescue StandardError => e
        raise IdJagError.new("temporarily_unavailable", "the identity provider's keys could not be read: #{e.message}")
      end
      raise bad.call("signature does not verify") unless key && JWS.verify(head["alg"], key, input, sig)

      now = Util.now
      auds = c["aud"].is_a?(Array) ? c["aud"] : [c["aud"]]
      raise bad.call("another issuer") unless c["iss"] == @issuer
      raise bad.call("not for this authorization server") unless auds.length == 1 && auds[0] == @audience
      raise bad.call("issued to another client") unless c["client_id"].is_a?(String) && c["client_id"] == client_id
      raise bad.call("expired") unless c["exp"].is_a?(Numeric) && c["exp"] + @skew >= now
      raise bad.call("issued in the future") unless c["iat"].is_a?(Numeric) && c["iat"] - @skew <= now
      raise bad.call("sub and jti are required") unless c["sub"].is_a?(String) && c["jti"].is_a?(String)
      # Before the jti is spent: a copy without the key cannot use the ID-JAG up.
      cnf_jkt = nil
      if c.key?("cnf")
        cnf = c["cnf"]
        raise bad.call("unsupported confirmation method (only DPoP cnf.jkt)") unless cnf.is_a?(Hash) && cnf["jkt"].is_a?(String)
        raise bad.call("bound to a DPoP key: a DPoP proof with that key is required") if dpop_jkt.to_s.empty?
        raise bad.call("the DPoP proof was made with another key") unless dpop_jkt == cnf["jkt"]

        cnf_jkt = cnf["jkt"]
      end
      raise bad.call("already used") unless @first_use.call(c["jti"], c["exp"].to_i)

      {
        "iss" => c["iss"], "sub" => c["sub"], "aud" => auds[0], "client_id" => c["client_id"], "jti" => c["jti"],
        "issued_at" => c["iat"].to_i, "expires_at" => c["exp"].to_i,
        "scopes" => c["scope"].is_a?(String) && !c["scope"].empty? ? c["scope"].split(" ") : [],
        "resource" => c["resource"], "tenant" => c["tenant"], "email" => c["email"], "auth_time" => c["auth_time"], "amr" => c["amr"],
        "cnf_jkt" => cnf_jkt, "claims" => c
      }
    end

    private

    def remember_once(jti, exp)
      @lock.synchronize do
        now = Util.now
        @seen.delete_if { |_, until_at| until_at < now }
        return false if @seen.key?(jti)

        @seen[jti] = exp + @skew
        true
      end
    end

    def load_keys
      unless @jwks_uri
        @jwks_uri = CrossAppAccess.discover(@issuer, @fetch)["jwks_uri"]
        raise "the identity provider names no jwks_uri" unless @jwks_uri.is_a?(String)
      end
      @keys = (@fetch.call(@jwks_uri)["keys"] || []).each_with_object({}) { |k, h| h[k["kid"]] = k if k["kid"] }
      @keys_at = Util.now
    end

    def key_for(kid)
      @lock.synchronize do
        load_keys if @keys_at.zero? || Util.now - @keys_at > 600
        if !@keys.key?(kid) && Util.now - @tried_at > 60
          @tried_at = Util.now
          load_keys
        end
        @keys[kid]
      end
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/setup_context.rb — the setup context the phone shows before linking
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  # 2FA setup context: where a first-time linking QR was asked for, as auth.validate_secret
  # answers it in "setupContext". Touchque records it from the request that made the QR,
  # generate_secret or reset_secret (the browser's address and its place, the browser and
  # device, the time), and keeps it on its servers, never in the QR. The phone shows it before
  # it links, so a person tricked into scanning someone else's QR sees that person's city and
  # device.
  #
  # A Hash with the API's keys ("ip", "location", "device", "requestedAt", "farFromPhone"),
  # each nil when Touchque does not know it, with a reader for each:
  #
  #   # validate_secret is the phone's call, with the secret it scanned (here: from a server)
  #   ctx = tq.auth.validate_secret(secret)["setupContext"] # nil: none recorded
  #   ctx.ip              # "203.0.113.7", or nil when Touchque has none to show
  #   ctx.location&.city  # "Berlin"
  #   ctx.device&.browser # "Safari"
  #   ctx.requested_at    # "2026-11-16T09:30:00.000Z", ISO 8601 text as Touchque sent it
  #   ctx.far_from_phone  # measured from the caller: this server's address here, not the phone's
  class SetupContext < Hash
    # The "setupContext" of a validate answer (the decoded JSON), or nil when it is missing,
    # null or not an object. Lenient: a field that is missing, null or of the wrong type is nil,
    # and fields Touchque adds later are left out.
    def self.parse(raw)
      return nil unless raw.is_a?(Hash)

      new.update("ip" => text(raw, "ip"), "location" => SetupLocation.parse(raw["location"]),
                 "device" => SetupDevice.parse(raw["device"]), "requestedAt" => text(raw, "requestedAt"),
                 "farFromPhone" => [true, false].include?(raw["farFromPhone"]) ? raw["farFromPhone"] : nil)
    end

    # @api private: raw[key] when it is a String, else nil.
    def self.text(raw, key)
      raw[key].is_a?(String) ? raw[key] : nil
    end

    # The address the QR was asked from, or nil.
    def ip
      self["ip"]
    end

    # Its place (a SetupLocation), or nil.
    def location
      self["location"]
    end

    # The browser that asked (a SetupDevice), or nil.
    def device
      self["device"]
    end

    # When the QR was asked for: ISO 8601 text, or nil.
    def requested_at
      self["requestedAt"]
    end

    # Whether that place is far from whoever called validate_secret (the phone, when the
    # Touchque app asks; your server, when it does): true, false, or nil when Touchque cannot tell.
    def far_from_phone
      self["farFromPhone"]
    end
  end

  # Where a first-time QR was asked from: "city" ("Berlin"), "country" ("Germany") and
  # "countryCode" ("DE"), each a String or nil.
  class SetupLocation < Hash
    # A SetupLocation, or nil when +raw+ is not an object (fields as SetupContext.parse reads them).
    def self.parse(raw)
      return nil unless raw.is_a?(Hash)

      new.update("city" => SetupContext.text(raw, "city"), "country" => SetupContext.text(raw, "country"),
                 "countryCode" => SetupContext.text(raw, "countryCode"))
    end

    def city
      self["city"]
    end

    def country
      self["country"]
    end

    def country_code
      self["countryCode"]
    end
  end

  # The browser that asked for a first-time QR, from its User-Agent: "browser" ("Safari"),
  # "os" ("iOS") and "model" ("iPhone"), each a String or nil.
  class SetupDevice < Hash
    # A SetupDevice, or nil when +raw+ is not an object (fields as SetupContext.parse reads them).
    def self.parse(raw)
      return nil unless raw.is_a?(Hash)

      new.update("browser" => SetupContext.text(raw, "browser"), "os" => SetupContext.text(raw, "os"),
                 "model" => SetupContext.text(raw, "model"))
    end

    def browser
      self["browser"]
    end

    def os
      self["os"]
    end

    def model
      self["model"]
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/resources/identity.rb — client.identity: Touchque Login admin: passkey domain, user store, custom domains
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  module Resources
    # Touchque Login Management API (tq.identity): your customers' accounts, roles,
    # business-customer organizations, apps, APIs, connections and the tenant itself,
    # from your server with your workspace key. Bodies and queries are Hashes with the
    # API's camelCase fields (symbol or string keys); answers are the API's JSON.
    #
    #   tq.identity.users.list(q: "ayse")
    #   tq.identity.users.block(user_id, reason: "chargeback")
    #   tq.identity.imports.start(users: [{ email: e, passwordHash: "$2b$10$..." }])
    class Identity
      attr_reader :users, :imports, :exports, :roles, :organizations, :clients, :apis, :connections, :custom_domains

      def initialize(http)
        @http = http
        @users = IdentityUsers.new(http)
        @imports = IdentityJobs.new(http, "imports")
        @exports = IdentityJobs.new(http, "exports")
        @roles = IdentityCrud.new(http, "/identity/roles", "roles")
        @organizations = IdentityOrganizations.new(http)
        @clients = IdentityClients.new(http)
        @apis = IdentityCrud.new(http, "/identity/apis", "apis")
        @connections = IdentityCrud.new(http, "/identity/connections", "connections")
        @custom_domains = IdentityCustomDomains.new(http)
      end

      # The tenant (404 not_enabled until it is set up).
      def get_tenant
        @http.get("/identity/tenant")
      end

      # Turns Touchque Login on (slug, displayName) or changes its settings.
      def update_tenant(body)
        @http.put("/identity/tenant", body)
      end

      def rotate_signing_key
        @http.post("/identity/tenant/signing-keys/rotate", {})
      end

      # The phone app the hosted pages tell customers to approve on ("Approve on the Acme app").
      # nil: your brand name when the Mobile SDK is set up, else Touchque (approverApp in the tenant shows which).
      def set_approver_app_name(name)
        @http.put("/identity/tenant", { "branding" => { "approverAppName" => name } })
      end

      # Serve sign-in only on the primary custom domain: {slug}.login.touchque.com redirects page loads there and
      # refuses other calls. Turning it on needs a verified primary domain with a working certificate.
      def set_custom_domain_only(on)
        @http.put("/identity/tenant", { "customDomainOnly" => on })
      end

      # The relying party ID of customer passkeys made on this domain or any host under it: nil (each passkey belongs
      # to the address it was made on), one of your verified custom domains, or a domain above one that your
      # organization verified ("acme.com" for "login.acme.com"), so passkeys keep working when sign-in moves to
      # another host under it. Returns the tenant (passkeyDomain). Set it before customers make passkeys. Refusals
      # (Touchque::APIError, the reason in error): 409 passkeys_exist when existing customer passkeys would stop
      # working (how many in data["count"]); 409 not_your_domain for a domain you have not proved; 409
      # organization_unavailable when your organization's verified domains could not be read (try again); 400
      # invalid_request (data["field"] "passkeyDomain") for what is not a domain. Before Touchque Login is set up for
      # the workspace: 400 invalid_request with data["field"] "slug" (update_tenant(slug:, displayName:) first).
      def set_passkey_domain(domain)
        @http.put("/identity/tenant", { "passkeyDomain" => domain })
      end

      # Checks a verified custom domain's certificate at the sign-in edge now (certificate: pending | active | error).
      def check_domain_certificate(domain_id)
        @http.post("/identity/custom-domains/#{Util.seg(domain_id)}/check-certificate", {})
      end

      # The delivery log. Message text only in the local dev inbox.
      def outbox(params = {})
        @http.get("/identity/outbox", params)
      end

      # Wrong passwords, suspicious addresses, bot challenge, breached passwords, new-browser notices, the risk engine.
      def get_attack_protection
        @http.get("/identity/attack-protection")
      end

      # Partial; the bot challenge's secret is write-only.
      def set_attack_protection(settings)
        @http.put("/identity/attack-protection", settings)
      end

      # What attack protection caught lately.
      def attack_events(params = {})
        @http.get("/identity/attack-protection/events", params)
      end

      # The email and SMS providers; secrets never come back (secretsSet).
      def get_delivery
        @http.get("/identity/delivery")
      end

      # Your own provider: email smtp, ses, postmark, sendgrid; sms twilio, netgsm, e.g.
      # { provider: "postmark", from: "login@acme.com", serverToken: "..." }. A secret left
      # out keeps its stored value.
      def set_delivery(channel, provider)
        @http.put("/identity/delivery/#{Util.seg(channel)}", provider)
      end

      # Back to Touchque's transport.
      def remove_delivery(channel)
        @http.delete("/identity/delivery/#{Util.seg(channel)}")
      end

      # One test message through the provider in use.
      def test_delivery(channel, to)
        @http.post("/identity/delivery/#{Util.seg(channel)}/test", { "to" => to })
      end

      # Moving your customers in from your own user database: url, enabled, active (asked only while passwords are on),
      # movedIn (accounts made from it so far), lastCall { at, event, ok, status, ms, error }, paused (5 failures in a
      # row pause it for a minute), updatedAt, signing. For an address with no account here yet Touchque POSTs
      # user_store.verify_password { email, password } (a password sign-in) or user_store.get_user { email } (a reset,
      # an email code, a sign-up) to url, signed like its webhooks (check each with webhook.verify), and takes
      # 200 { "user" => { "id", "email", ... } } or { "user" => nil } (404 counts as nil; the same for an unknown
      # address and a wrong password) within 5 seconds.
      def get_user_store
        @http.get("/identity/user-store")
      end

      # Sets the endpoint (https) and whether it is asked. nil is left out and keeps the value set (the first time, url
      # is required and enabled defaults to true). Asking it needs passwords on (409 passwords_off). Returns the
      # settings.
      def set_user_store(url: nil, enabled: nil)
        body = {}
        body["url"] = url unless url.nil?
        body["enabled"] = enabled unless enabled.nil?
        @http.put("/identity/user-store", body)
      end

      # One signed user_store.ping to url (nil or "": the endpoint set): { "ok", "error", "ms" }. An endpoint that
      # fails is "ok" => false with the reason in "error", not an exception.
      def test_user_store(url: nil)
        @http.post("/identity/user-store/test", Util.compact({ "url" => url }))
      end

      # Stops asking your user database; accounts already moved in stay. 204 whether or not one was set: a 404 is
      # not_enabled (Touchque Login is not set up), never "already removed".
      def remove_user_store
        @http.delete("/identity/user-store")
      end
    end

    # List, get, create, update and delete for one kind of Touchque Login object.
    class IdentityCrud
      def initialize(http, base, list_key)
        @http = http
        @base = base
        @list_key = list_key
      end

      def list(params = {})
        @http.get(@base, params)[@list_key] || []
      end

      def get(id)
        @http.get("#{@base}/#{Util.seg(id)}")
      end

      def create(body)
        @http.post(@base, body)
      end

      def update(id, body)
        @http.patch("#{@base}/#{Util.seg(id)}", body)
      end

      def delete(id)
        @http.delete("#{@base}/#{Util.seg(id)}")
      end
    end

    # Your own sign-in domains (login.acme.com): list, overview, get, create({ domain: }), verify, update(id,
    # { primary: true }) and delete. Each carries dns (the last DNS check: points, cloudflareProxy, caaBlocks,
    # problems) and autoCheckUntil (checked by itself every 5 minutes until then).
    class IdentityCustomDomains < IdentityCrud
      def initialize(http)
        super(http, "/identity/custom-domains", "domains")
      end

      # The list's whole answer, always with its three keys: "domains" (an Array: what list returns),
      # "verifiedDomains" (your organization's verified domains, an Array of Strings: a passkey domain above a custom
      # domain must be one of them; nil when they could not be read) and "slugPasskeys" (an Integer: customer passkeys
      # made on {slug}.login.touchque.com, which stay with that address and do not work on a custom domain).
      def overview
        answer = @http.get(@base)
        answer = {} unless answer.is_a?(Hash)
        answer.merge("domains" => answer["domains"].is_a?(Array) ? answer["domains"] : [],
                     "verifiedDomains" => answer["verifiedDomains"], "slugPasskeys" => answer["slugPasskeys"])
      end

      # The domain with this id, found in list (the API has no read by id). An id the workspace does not have raises
      # Touchque::APIError 404 with error "not_found", as the API answers one.
      def get(id)
        list.find { |domain| domain.is_a?(Hash) && domain["id"] == id.to_s } ||
          raise(APIError.new(404, { "error" => "not_found", "message" => "No custom domain with this id" }))
      end

      # Checks the DNS TXT record now (a domain your organization verified, or one under it, needs none) and what
      # the domain's DNS says (dns); returns the domain.
      def verify(id)
        @http.post("#{@base}/#{Util.seg(id)}/verify", {})
      end
    end

    # Your customers' apps (OpenID Connect clients).
    class IdentityClients < IdentityCrud
      def initialize(http)
        super(http, "/identity/clients", "clients")
      end

      # A new client secret: it is in the answer, this once.
      def rotate_secret(client_id)
        @http.post("#{@base}/#{Util.seg(client_id)}/rotate-secret", {})
      end
    end

    # Business customers, their members and invitations.
    class IdentityOrganizations < IdentityCrud
      def initialize(http)
        super(http, "/identity/organizations", "organizations")
      end

      def members(org_id)
        @http.get("#{org(org_id)}/members")
      end

      def add_members(org_id, user_ids)
        @http.post("#{org(org_id)}/members", { "userIds" => user_ids.to_a })
      end

      def remove_member(org_id, user_id)
        @http.delete("#{org(org_id)}/members/#{Util.seg(user_id)}")
      end

      def set_connections(org_id, connections)
        @http.put("#{org(org_id)}/connections", { "connections" => connections })
      end

      def invitations(org_id)
        @http.get("#{org(org_id)}/invitations")
      end

      # The link opens the app's sign-in route (initiateLoginUri) with organization and invitation.
      def invite(org_id, invitation)
        @http.post("#{org(org_id)}/invitations", invitation)
      end

      def revoke_invitation(org_id, invitation_id)
        @http.delete("#{org(org_id)}/invitations/#{Util.seg(invitation_id)}")
      end

      private

      def org(org_id)
        "#{@base}/#{Util.seg(org_id)}"
      end
    end

    # Bulk user imports and exports, running in the background.
    class IdentityJobs
      def initialize(http, kind)
        @http = http
        @kind = kind
      end

      # Imports: { users: [...], upsert: true }; exports: { format: "csv" | "json" }.
      def start(body)
        @http.post("/identity/users-#{@kind}", body)
      end

      def get(job_id)
        @http.get("/identity/users-#{@kind}/#{Util.seg(job_id)}")
      end

      # Exports: the finished file (CSV or JSON text).
      def file(job_id)
        @http.get_text("/identity/users-#{@kind}/#{Util.seg(job_id)}/file")
      end

      # Polls until the job is done or failed (or the timeout passes: the last state).
      def wait(job_id, interval: 1.0, timeout: 600.0)
        deadline = Time.now + timeout
        loop do
          job = get(job_id)
          return job if job["status"] != "running" || Time.now > deadline

          sleep interval
        end
      end
    end

    # A tenant's customer accounts.
    class IdentityUsers
      def initialize(http)
        @http = http
      end

      # Query: q, blocked, emailVerified, connection, organization, limit, cursor.
      def list(params = {})
        @http.get("/identity/users", params)
      end

      def get(user_id)
        @http.get(u(user_id))
      end

      # email and: password, passwordHash (bcrypt/argon2), customPasswordHash, emailVerified,
      # name, givenName, familyName, phone, locale, userMetadata, appMetadata, sendVerificationEmail.
      def create(user)
        @http.post("/identity/users", user)
      end

      # Metadata is merged; a key set to nil is removed.
      def update(user_id, changes)
        @http.patch(u(user_id), changes)
      end

      # Erasure (KVKK/GDPR): the account and every workspace row that names it.
      def delete(user_id)
        @http.delete(u(user_id))
      end

      def block(user_id, reason: nil)
        @http.post("#{u(user_id)}/block", Util.compact({ "reason" => reason }))
      end

      def unblock(user_id)
        @http.post("#{u(user_id)}/unblock", {})
      end

      # Everything about the person (KVKK/GDPR access request); never hashes.
      def export(user_id)
        @http.get("#{u(user_id)}/export")
      end

      def sessions(user_id)
        @http.get("#{u(user_id)}/sessions")
      end

      # Ends one of the user's sessions.
      def end_session(user_id, session_id)
        @http.delete("#{u(user_id)}/sessions/#{Util.seg(session_id)}")
      end

      def sign_out_everywhere(user_id)
        @http.delete("#{u(user_id)}/sessions")
      end

      # Removes passkeys, unlinks the Touchque app, turns email codes off, signs out everywhere.
      def reset_mfa(user_id)
        @http.delete("#{u(user_id)}/mfa")
      end

      # Accounts at providers whose tokens the vault keeps for the user (connections with tokenVault on).
      def connected_accounts(user_id)
        @http.get("#{u(user_id)}/connected-accounts")
      end

      # Deletes the stored tokens: apps stop using the account for the user; signing in with it stays.
      def disconnect_account(user_id, account_id)
        @http.delete("#{u(user_id)}/connected-accounts/#{Util.seg(account_id)}")
      end

      def unlink_identity(user_id, identity_id, force: false)
        @http.delete("#{u(user_id)}/identities/#{Util.seg(identity_id)}#{force ? "?force=true" : ""}")
      end

      def send_verification_email(user_id, return_to: nil)
        @http.post("#{u(user_id)}/verification-email", Util.compact({ "returnTo" => return_to }))
      end

      # send_email: false: the link comes back for you to deliver.
      def password_reset(user_id, send_email: true, ttl_sec: nil)
        body = { "sendEmail" => send_email }
        body["ttlSec"] = ttl_sec unless ttl_sec.nil?
        @http.post("#{u(user_id)}/password-reset", body)
      end

      def roles(user_id)
        @http.get("#{u(user_id)}/roles")
      end

      def add_roles(user_id, role_ids, organization_id: nil)
        body = { "roleIds" => role_ids.to_a }
        body["organizationId"] = organization_id unless organization_id.nil?
        @http.post("#{u(user_id)}/roles", body)
      end

      def remove_role(user_id, role_id, organization_id: nil)
        @http.delete("#{u(user_id)}/roles/#{Util.seg(role_id)}#{organization_id ? "?organizationId=#{Util.seg(organization_id)}" : ""}")
      end

      def logs(user_id, limit: nil)
        @http.get("#{u(user_id)}/logs", { "limit" => limit })
      end

      private

      def u(user_id)
        "/identity/users/#{Util.seg(user_id)}"
      end
    end
  end
end

# ─────────────────────────────────────────────────────────────
# From lib/touchque/resources/actions.rb — client.action_types (and Touchque Actions): action types: define/list, the category (6.1)
# ─────────────────────────────────────────────────────────────

# frozen_string_literal: true

module Touchque
  module Resources
    # Action types (LOGIN, SEND_MONEY...): what a user is asked to approve. Define them
    # from code at start-up instead of clicking them into the dashboard.
    class ActionTypes
      # The Second Thought questions an action type can ask (at most two).
      SECOND_THOUGHT_QUESTIONS = %w[someone_guiding safe_account remote_access asked_for_code support_call
                                    met_online promised_return know_recipient sim_in_hand].freeze

      # The categories an action type can have: what kind of approval it is, so your
      # statistics group the same way in every workspace. Touchque matches them
      # case-insensitively and stores them lower-case.
      CATEGORIES = %w[sign_in payment transfer account security data_access admin other].freeze

      # The default of define's category: (left out: the category is not sent).
      NOT_GIVEN = Object.new.freeze
      private_constant :NOT_GIVEN

      def initialize(http)
        @http = http
      end

      # Creates the action type, or updates its name, description, critical flag,
      # Second Thought questions ({questions: [...], locale: "tr" | "en"}; questions: []
      # turns them off; nil keeps what the dashboard has) and category (one of
      # CATEGORIES, a String or Symbol; nil clears it; left out keeps what the
      # dashboard has; any other value is refused with 400 invalid_request, field
      # "category"). Never re-enables a type an admin disabled.
      def define(type, name: nil, description: nil, critical: nil, second_thought: nil, category: NOT_GIVEN)
        body = { "type" => type, "name" => name || type }
        body["description"] = description unless description.nil?
        body["critical"] = critical unless critical.nil?
        body["secondThought"] = Util.stringify(second_thought) unless second_thought.nil?
        body["category"] = Util.stringify(category) unless category.equal?(NOT_GIVEN)
        @http.post("/action-types", body)
      end

      # Every action type, each with its "category" (one of CATEGORIES, or nil).
      def list
        @http.get("/action-types")
      end
    end

    # Touchque Actions: your own code at points of the approval pipeline (before the push
    # is sent, the silent sign-in decision, after an approval, fraud reports, device and
    # recovery events). Touchque runs it in a sandbox; this resource deploys, tests,
    # replays and observes it.
    #
    #   tq.actions.deploy("night-alert", trigger: "approval.decided",
    #                     template: { id: "alert", params: { channel: "slack", when: { countries: ["TR"] } } })
    #
    # Action code itself is JavaScript (exports.onExecute = async (event, api) => {...}),
    # whatever language your server is written in.
    class Actions
      SLUG = /\A[a-z0-9][a-z0-9-]{1,62}\z/.freeze
      TEMPLATE = /\A[a-z_]{1,64}\z/.freeze

      attr_reader :secrets

      def initialize(http)
        @http = http
        @secrets = ActionSecrets.new(http)
      end

      # Creates the Action or adds a version and makes it live (idempotent). A version
      # asking for a loosening capability (skip_number_match, override_block,
      # allow_silent) waits for an admin's phone approval: then "deployed" is false and
      # "approval" => {"required" => true}.
      def deploy(slug, trigger: nil, code: nil, template: nil, name: nil, secrets: nil, allowed_hosts: nil,
                 capabilities: nil, on_failure: nil, order: nil, enabled: nil, activate: nil)
        path = slug_path(slug)
        raise ConfigError, "actions.deploy() needs code or template" if code.nil? && template.nil?

        body = draft(trigger: trigger, code: code, template: template, secrets: secrets, allowed_hosts: allowed_hosts, capabilities: capabilities)
        body["name"] = name unless name.nil?
        body["onFailure"] = on_failure unless on_failure.nil?
        body["order"] = order unless order.nil?
        body["enabled"] = enabled unless enabled.nil?
        body["activate"] = activate unless activate.nil?
        @http.put(path, body)
      end

      def list
        @http.get("/actions")["actions"] || []
      end

      # The Action, the active version's code and its versions.
      def get(slug)
        @http.get(slug_path(slug))
      end

      def version(slug, number)
        @http.get("#{slug_path(slug)}/versions/#{Integer(number)}")
      end

      # Rename, turn on or off, reorder, change on_failure.
      def update(slug, name: nil, enabled: nil, order: nil, on_failure: nil)
        body = { "name" => name, "enabled" => enabled, "order" => order, "onFailure" => on_failure }.reject { |_, v| v.nil? }
        res = @http.patch(slug_path(slug), body)
        res["action"] || res
      end

      def delete(slug)
        @http.delete(slug_path(slug))
      end

      # Back to +version+, or to the newest runnable version before the active one.
      def rollback(slug, version: nil)
        @http.post("#{slug_path(slug)}/rollback", version.nil? ? {} : { "version" => version })
      end

      # Runs a draft (or the deployed Action +slug+) once on a recorded event, your own
      # event or the trigger's sample. Sends nothing.
      def test(trigger: nil, code: nil, template: nil, slug: nil, secrets: nil, allowed_hosts: nil, capabilities: nil,
               event_id: nil, event: nil, network: nil)
        body = draft(trigger: trigger, code: code, template: template, slug: slug, secrets: secrets, allowed_hosts: allowed_hosts, capabilities: capabilities)
        body["eventId"] = event_id unless event_id.nil?
        body["event"] = Util.stringify(event) unless event.nil?
        body["network"] = network unless network.nil?
        @http.post("/actions/test", body)
      end

      # Replays a draft against recent real decisions: how many it would have changed
      # ("changed", "transitions" such as "push→number_match" => 12), notifications,
      # errors and timing. +replaces+: the deployed Action it would replace.
      def dry_run(trigger: nil, code: nil, template: nil, slug: nil, secrets: nil, allowed_hosts: nil, capabilities: nil,
                  replaces: nil, on_failure: nil, limit: nil, since: nil)
        body = draft(trigger: trigger, code: code, template: template, slug: slug, secrets: secrets, allowed_hosts: allowed_hosts, capabilities: capabilities)
        body["replaces"] = replaces unless replaces.nil?
        body["onFailure"] = on_failure unless on_failure.nil?
        body["limit"] = limit unless limit.nil?
        body["since"] = since.respond_to?(:iso8601) ? since.iso8601 : since unless since.nil?
        @http.post("/actions/dry-run", body)
      end

      # Recorded events (newest first, kept 30 days); use an id with test(event_id:).
      def events(trigger: nil, limit: nil)
        @http.get("/actions/events", { "trigger" => trigger, "limit" => limit })["events"] || []
      end

      # Live runs: decision, notifications, console output, errors.
      def logs(slug, limit: nil, before: nil)
        before = before.iso8601 if before.respond_to?(:iso8601)
        @http.get("#{slug_path(slug)}/logs", { "limit" => limit, "before" => before })["logs"] || []
      end

      # +window+: 1h, 24h (default), 7d or 30d.
      def metrics(slug, window: nil)
        @http.get("#{slug_path(slug)}/metrics", { "window" => window })
      end

      # Every trigger with its decisions, capabilities, notification types and a sample event.
      def triggers
        @http.get("/actions/triggers")
      end

      def templates
        @http.get("/actions/templates")["templates"] || []
      end

      # A template as plain code (to read, or to start a code Action from).
      def render_template(id, trigger, params = {})
        raise ConfigError, "Unknown template id" unless id.to_s.match?(TEMPLATE)

        @http.post("/actions/templates/#{id}/render", { "trigger" => trigger, "params" => Util.stringify(params || {}) })
      end

      private

      def slug_path(slug)
        raise ConfigError, "An Action slug is 2-63 lowercase letters, digits or - (e.g. \"night-alert\")" unless slug.to_s.match?(SLUG)

        "/actions/#{slug}"
      end

      def draft(trigger: nil, code: nil, template: nil, slug: nil, secrets: nil, allowed_hosts: nil, capabilities: nil)
        body = {}
        body["trigger"] = trigger unless trigger.nil?
        body["slug"] = slug unless slug.nil?
        body["code"] = code unless code.nil?
        body["template"] = Util.stringify(template) unless template.nil?
        body["secrets"] = secrets unless secrets.nil?
        body["allowedHosts"] = allowed_hosts unless allowed_hosts.nil?
        body["capabilities"] = capabilities unless capabilities.nil?
        body
      end
    end

    # Secrets your Actions read (event.secrets.NAME) or notify with. A value is encrypted
    # and never readable again through the API.
    class ActionSecrets
      NAME = /\A[A-Z][A-Z0-9_]{0,63}\z/.freeze

      def initialize(http)
        @http = http
      end

      def set(name, value)
        path = path(name)
        raise ConfigError, "A secret value is a non-empty string" if value.to_s.empty?

        @http.put(path, { "value" => value })
      end

      # Names only.
      def list
        @http.get("/actions/secrets")["secrets"] || []
      end

      def delete(name)
        @http.delete(path(name))
      end

      private

      def path(name)
        raise ConfigError, "A secret name is capital letters, digits or _ (e.g. SLACK_WEBHOOK_URL)" unless name.to_s.match?(NAME)

        "/actions/secrets/#{name}"
      end
    end
  end
end
