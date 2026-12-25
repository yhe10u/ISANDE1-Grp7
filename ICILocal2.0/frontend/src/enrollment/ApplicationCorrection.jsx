// Where an applicant uses the one-time code from the registrar to correct an application that was already sent.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import EnrollmentSubmission, { PortalPage } from './EnrollmentSubmission.jsx';
import { CaptchaBox, usePortalCaptcha } from './PortalCaptcha.jsx';
import { formatMoment } from './applicantDates.js';
import { openApplicationCorrection } from './studentSubmissionApi.js';
import './enrollment-submission.css';

export default function ApplicationCorrection({ standalone = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [number, setNumber] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [correction, setCorrection] = useState(null);
  const [sent, setSent] = useState(false);
  const question = usePortalCaptcha(!correction && !sent);
  const heading = useRef(null);

  // The link from the registrar carries the number and the code after the #, which browsers do not send to a server.
  // They are taken out of the address at once, so that they stay out of the history and of a shared screen.
  useEffect(() => {
    if (!location.hash) return;
    const given = new URLSearchParams(location.hash.slice(1));
    setNumber(given.get('number') ?? '');
    setCode(given.get('code') ?? '');
    navigate({ pathname: location.pathname, search: location.search }, { replace: true });
  }, [location, navigate]);

  // The form that had the focus is gone, so the new part takes it.
  useEffect(() => {
    if (correction || sent) heading.current?.focus();
  }, [correction, sent]);

  async function open(event) {
    event.preventDefault();
    if (!number.trim() || !code.trim()) {
      setError('Enter your application number and your correction code.');
      return;
    }
    if (!question.ready()) return;
    setBusy(true);
    setError('');
    try {
      const opened = await openApplicationCorrection({
        applicationNumber: number.trim(),
        code: code.trim(),
        captchaToken: question.captcha.token,
        captchaAnswer: question.answer.trim(),
      });
      setCorrection({ ...opened, code: code.trim() });
    } catch (failure) {
      setError(failure.message);
      question.refresh();
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    setCorrection(null);
    setCode('');
    setSent(true);
  }

  const content = (
    <div className="submission-page">
      <header className="submission-header">
        <p className="eyebrow">Student Portal, Online Enrollment</p>
        <h1>Correct My Application</h1>
        {!correction && !sent && (
          <p>
            Use the code from the registrar&apos;s office. If you do not have a code, contact the registrar&apos;s office with your application
            number.
          </p>
        )}
      </header>

      {sent && (
        <section className="submission-confirmation" aria-labelledby="correction-sent">
          <h2 id="correction-sent" ref={heading} tabIndex={-1}>
            Your correction was sent. The registrar will check it again.
          </h2>
          <p>You do not need to send a new application.</p>
          {standalone && (
            <div className="submission-actions">
              <Link className="button button-outline" to="/apply">
                Go to the enrollment page
              </Link>
            </div>
          )}
        </section>
      )}

      {correction && (
        <>
          <section className="submission-review-box" aria-labelledby="correction-message">
            <h2 id="correction-message" ref={heading} tabIndex={-1}>
              What the registrar asked you to correct
            </h2>
            <p className="submission-correction-message">{correction.message}</p>
            <p className="field-help">
              Application {correction.applicationNumber}. Send your correction before {formatMoment(correction.expiresAt)}. You can send it only
              once, so check everything first.
            </p>
          </section>
          <EnrollmentSubmission correction={correction} onCorrected={finish} />
        </>
      )}

      {!correction && !sent && (
        <form className="submission-card" onSubmit={open} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="submission-grid submission-grid-2">
            <div className="submission-field">
              <label htmlFor="correction-number">
                Application number<span className="submission-required">*</span>
              </label>
              <input
                id="correction-number"
                type="text"
                autoComplete="off"
                maxLength={80}
                value={number}
                disabled={busy}
                onChange={event => setNumber(event.target.value)}
              />
            </div>
            <div className="submission-field">
              <label htmlFor="correction-code">
                Correction code<span className="submission-required">*</span>
              </label>
              <input
                id="correction-code"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={30}
                placeholder="ABCD-EFGH-JKLM"
                value={code}
                disabled={busy}
                onChange={event => setCode(event.target.value)}
              />
            </div>
          </div>
          <CaptchaBox question={question} disabled={busy} />
          <div className="submission-actions">
            <button type="submit" className="button" disabled={busy}>
              {busy ? 'Opening…' : 'Open my application'}
            </button>
          </div>
        </form>
      )}
    </div>
  );

  return standalone ? <PortalPage>{content}</PortalPage> : content;
}
