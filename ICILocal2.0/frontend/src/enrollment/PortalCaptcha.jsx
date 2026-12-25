// The verification question of the public pages. A question can be answered once, so every try needs a new one.
import { useEffect, useState } from 'react';
import { loadPortalCaptcha } from './studentSubmissionApi.js';

/** Loads a question while `active`; `refresh` asks for another one. */
export function usePortalCaptcha(active) {
  const [captcha, setCaptcha] = useState(null);
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setAnswer('');
    loadPortalCaptcha(controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setCaptcha(data || null);
      })
      .catch(err => {
        if (err?.name !== 'AbortError' && !controller.signal.aborted) {
          setCaptcha(null);
          setError(err?.message || 'Unable to load verification challenge. Try refreshing.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [active, tick]);

  /** Says what is missing and returns false, or returns true when the answer can be sent. */
  function ready() {
    if (!captcha?.token) {
      setError('Verification challenge is not loaded yet. Click "New challenge" and try again.');
      return false;
    }
    if (captcha.provider !== 'turnstile' && !answer.trim()) {
      setError('Enter your answer to the verification challenge before submitting.');
      return false;
    }
    return true;
  }

  return { captcha, loading, answer, setAnswer, error, setError, ready, refresh: () => setTick(value => value + 1) };
}

export function CaptchaBox({ question, disabled }) {
  const { captcha, loading, answer, setAnswer, error, setError, refresh } = question;
  return (
    <div className="submission-captcha-box" aria-labelledby="captcha-heading">
      <div className="submission-captcha-head">
        <div>
          <h3 id="captcha-heading">Human Verification (CAPTCHA)</h3>
          <p className="field-help" style={{ margin: 0 }}>
            Complete this quick check to protect the enrollment portal from automated spam.
          </p>
        </div>
        <button type="button" className="button button-outline" disabled={loading || disabled} onClick={refresh}>
          {loading ? 'Loading…' : 'New challenge'}
        </button>
      </div>

      {loading && <p role="status" className="field-help">Loading verification challenge…</p>}
      {!loading && captcha?.prompt && (
        <div className="submission-field">
          <label htmlFor="sub-captcha-answer">
            {captcha.prompt}
            <span className="submission-required">*</span>
          </label>
          <input
            id="sub-captcha-answer"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={16}
            placeholder="Enter the number"
            aria-label="CAPTCHA answer"
            aria-invalid={Boolean(error)}
            value={answer}
            disabled={disabled}
            onChange={event => {
              setAnswer(event.target.value);
              setError('');
            }}
          />
        </div>
      )}
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
