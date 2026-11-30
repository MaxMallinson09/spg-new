import { useState, useCallback, useEffect, useRef } from 'react'

import ThemePicker from './ThemePicker'
import UserMenu from './UserMenu'
import PasswordText from './PasswordText'

import {
  generateSimplePassword,
  generateAdvancedPassword,
  formatSimplePasswordReading,
  formatSimplePasswordPhonetic,
  ADVANCED_MIN_LENGTH,
  ADVANCED_MAX_LENGTH,
  ADVANCED_DEFAULT_LENGTH,
  type GeneratedPassword,
} from '../lib/passwords'

export { generatePassword, generateAdvancedPassword } from '../lib/passwords'

type CopyState = 'idle' | 'copied' | 'cleared' | 'failed' | 'clear-failed'

export default function PasswordGenerator() {
  // Generated after mount, never during SSR: the server and the client would
  // otherwise render two different passwords and fail hydration.
  const [generated, setGenerated] = useState<GeneratedPassword | null>(null)
  const password = generated?.password ?? null
  const [generationFailed, setGenerationFailed] = useState(false)
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [hasCopied, setHasCopied] = useState(false)
  const copyAttempt = useRef(0)
  const [spin, setSpin] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [showReadingGuide, setShowReadingGuide] = useState(false)
  const [showPhonetic, setShowPhonetic] = useState(false)
  const [length, setLength] = useState(ADVANCED_DEFAULT_LENGTH)
  const [now, setNow] = useState<Date | null>(null)
  const readingGuide = !advanced && showReadingGuide && generated
    ? formatSimplePasswordReading(generated)
    : null
  const phoneticParts = !advanced && showReadingGuide && showPhonetic && generated
    ? formatSimplePasswordPhonetic(generated)
    : null

  const createPassword = useCallback((): GeneratedPassword | null => {
    try {
      const next = advanced
        ? { password: generateAdvancedPassword(length) }
        : generateSimplePassword()
      setGenerationFailed(false)
      return next
    } catch {
      setGenerationFailed(true)
      return null
    }
  }, [advanced, length])

  // Covers the first render and every later change of mode or length, so the
  // password on screen always matches the controls above it.
  useEffect(() => {
    setGenerated(createPassword())
    copyAttempt.current += 1
    setCopyState('idle')
  }, [createPassword])

  useEffect(() => {
    let timer = 0
    const syncClock = () => {
      const current = new Date()
      setNow(current)
      window.clearTimeout(timer)
      // Align every tick to just past the next wall-clock second boundary so
      // the taskbar stays in sync with the OS clock instead of drifting behind.
      timer = window.setTimeout(syncClock, 1000 - current.getMilliseconds() + 5)
    }
    syncClock()
    window.addEventListener('focus', syncClock)
    window.addEventListener('pageshow', syncClock)
    document.addEventListener('visibilitychange', syncClock)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', syncClock)
      window.removeEventListener('pageshow', syncClock)
      document.removeEventListener('visibilitychange', syncClock)
    }
  }, [])

  const regenerate = useCallback(() => {
    const next = createPassword()
    setGenerated(next)
    copyAttempt.current += 1
    setCopyState('idle')
    if (!next) return
    setSpin(true)
    window.setTimeout(() => setSpin(false), 420)
  }, [createPassword])

  const copy = useCallback(async () => {
    if (!password) return
    const attempt = ++copyAttempt.current
    let outcome: CopyState = 'copied'
    try {
      await navigator.clipboard.writeText(password)
      setHasCopied(true)
    } catch {
      outcome = 'failed'
    }
    if (copyAttempt.current !== attempt) return

    setCopyState(outcome)
    if (outcome === 'copied') {
      window.setTimeout(() => {
        if (copyAttempt.current === attempt) setCopyState('idle')
      }, 1800)
    }
  }, [password])

  const clearClipboard = useCallback(async () => {
    const attempt = ++copyAttempt.current
    let outcome: CopyState = 'cleared'
    try {
      await navigator.clipboard.writeText('')
      setHasCopied(false)
    } catch {
      outcome = 'clear-failed'
    }
    if (copyAttempt.current !== attempt) return

    setCopyState(outcome)
    if (outcome === 'cleared') {
      window.setTimeout(() => {
        if (copyAttempt.current === attempt) setCopyState('idle')
      }, 1800)
    }
  }, [])

  const handlePasswordClick = useCallback(() => {
    if (!password) return
    // Let manual drag-selection work normally without hijacking it.
    if (window.getSelection()?.toString()) return
    void copy()
  }, [password, copy])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          (target.tagName === 'INPUT' &&
            !['checkbox', 'radio', 'button', 'range'].includes(
              (target as HTMLInputElement).type,
            )))
      ) {
        return
      }
      const key = event.key.toLowerCase()
      if (key === 'n') {
        event.preventDefault()
        regenerate()
      } else if (key === 'c' && password && !window.getSelection()?.toString()) {
        event.preventDefault()
        void copy()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [regenerate, copy, password])

  return (
    <>
      {/* Sits outside <main> so it is exposed as the page banner. It is
          position: fixed, so pulling it out of the card changes nothing
          visually. */}
      <header className="pw-taskbar">
        {now && (
          <span className="pw-taskbar__clock">
            {now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
            {' · '}
            {now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        )}
        <ThemePicker />
        <UserMenu />
      </header>

      <main className="pw-card">
        <span className="pw-eyebrow">Simple Password Generator</span>
        <h1 className="pw-title">Generate a secure password</h1>
        <p className="pw-subtitle">
          {advanced
            ? 'Fully random characters at whatever length you need.'
            : 'Two words, a three-digit number, one symbol — easy to read, easy to remember.'}
        </p>

        <div className="pw-mode">
          {/* A real checkbox, so it is a switch to assistive tech and reachable
              by keyboard for free; the track and knob below are just its
              visible skin. */}
          <label className="pw-switch" htmlFor="pw-advanced">
            <input
              id="pw-advanced"
              type="checkbox"
              role="switch"
              className="pw-switch__input"
              checked={advanced}
              onChange={(event) => setAdvanced(event.target.checked)}
            />
            <span className="pw-switch__track" aria-hidden="true">
              <span className="pw-switch__knob" />
            </span>
            <span className="pw-switch__text">
              Advanced mode
              <span className="pw-switch__hint">
                {advanced ? 'Random characters, your chosen length' : 'Word-based, easy to say aloud'}
              </span>
            </span>
          </label>
          {!advanced && (
            <label className="pw-switch" htmlFor="pw-reading-guide">
              <input
                id="pw-reading-guide"
                type="checkbox"
                role="switch"
                className="pw-switch__input"
                checked={showReadingGuide}
                onChange={(event) => setShowReadingGuide(event.target.checked)}
              />
              <span className="pw-switch__track" aria-hidden="true">
                <span className="pw-switch__knob" />
              </span>
              <span className="pw-switch__text">How to say it</span>
            </label>
          )}
        </div>

        {advanced && (
          <div className="pw-length">
            <div className="pw-length__header">
              <label className="pw-length__label" htmlFor="pw-length">
                Password length
              </label>
              <output className="pw-length__value" htmlFor="pw-length">
                {length}
              </output>
            </div>
            <input
              id="pw-length"
              type="range"
              className="pw-length__slider"
              min={ADVANCED_MIN_LENGTH}
              max={ADVANCED_MAX_LENGTH}
              step={1}
              value={length}
              onChange={(event) => setLength(Number(event.target.value))}
            />
            <div className="pw-length__scale" aria-hidden="true">
              <span>{ADVANCED_MIN_LENGTH}</span>
              <span>{ADVANCED_MAX_LENGTH}</span>
            </div>
          </div>
        )}

        <div className="pw-display" role="status" aria-live="polite">
          <h2 className="pw-sr-only">Your password</h2>
          {/* The dotted placeholder is pure filler while the first password is
              generated; the meta line below already says so in words. */}
          <div
            className={`pw-display__copy-zone ${password ? 'pw-display__copy-zone--clickable' : ''}`}
            onClick={handlePasswordClick}
            title={password ? 'Click to copy password' : undefined}
          >
            <PasswordText password={password} advanced={advanced} parts={generated?.parts} />
          </div>
          <span className="pw-display__meta">
            {password
              ? `${password.length} characters`
              : generationFailed
                ? 'Password unavailable'
                : 'Picking your words…'}
          </span>
          {generationFailed ? (
            <span className="pw-display__hint">
              Secure random generation is unavailable in this browser.
            </span>
          ) : (
            password && (
              <span className="pw-display__hint">
                {advanced
                  ? 'Case-sensitive · no spaces · click password to copy'
                  : 'Only the first letter is a capital · no spaces · click password to copy'}
              </span>
            )
          )}
          {readingGuide && (
            <div className="pw-display__reading">
              <span className="pw-display__meta">Read aloud</span>
              <span className="pw-display__hint">{readingGuide}</span>
              <button
                type="button"
                className="pw-phonetic-toggle"
                aria-expanded={showPhonetic}
                onClick={() => setShowPhonetic((open) => !open)}
              >
                {showPhonetic ? 'Hide phonetic spelling' : 'Spell it out (NATO)'}
              </button>
              {phoneticParts && (
                <dl className="pw-phonetic-list">
                  {phoneticParts.map((item, index) => (
                    <div className="pw-phonetic-item" key={index}>
                      <dt className="pw-phonetic-item__part">{item.label}</dt>
                      <dd className="pw-phonetic-item__spelled">{item.spelled}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
        </div>

        <div className="pw-actions">
          <button
            type="button"
            onClick={regenerate}
            className={`pw-btn pw-btn--primary ${spin ? 'pw-btn--spin' : ''}`}
          >
            <span className="pw-btn__icon" aria-hidden="true">
              &#8635;
            </span>
            New password
          </button>
          <button
            type="button"
            onClick={copy}
            className="pw-btn pw-btn--ghost"
            disabled={!password}
          >
            {copyState === 'copied' ? 'Copied!' : 'Copy'}
          </button>
          <div className="pw-utility-row">
            <span className="pw-shortcuts-hint" aria-hidden="true">
              Shortcuts: <kbd>N</kbd> new · <kbd>C</kbd> copy
            </span>
            <button
              type="button"
              onClick={clearClipboard}
              className={`pw-utility-btn ${hasCopied ? 'pw-utility-btn--active' : ''}`}
            >
              {copyState === 'cleared' ? 'Clipboard cleared' : 'Clear clipboard'}
            </button>
          </div>
          <p
            className={
              copyState === 'failed' || copyState === 'clear-failed'
                ? 'pw-copy-feedback'
                : 'pw-sr-only'
            }
            role="status"
            aria-live="polite"
          >
            {copyState === 'copied'
              ? 'Password copied to the clipboard.'
              : copyState === 'cleared'
                ? 'Clipboard cleared.'
                : copyState === 'failed'
                  ? 'Couldn’t copy. Select the password and copy it manually.'
                  : copyState === 'clear-failed'
                    ? 'Couldn’t clear the clipboard automatically.'
                    : ''}
          </p>
        </div>

        <h2 className="pw-sr-only">What every password contains</h2>
        {/* role="list" is redundant in theory, but `list-style: none` strips
            list semantics in Safari/VoiceOver and this list is the only place
            the password rules are stated. */}
        <ul className="pw-checklist" role="list">
          {advanced ? (
            <>
              <li>{length} characters long</li>
              <li>Upper and lower case letters</li>
              <li>At least one number</li>
              <li>One of ! ? *</li>
            </>
          ) : (
            <>
              <li>10&ndash;14 characters long</li>
              <li>Two easy words that are simple to say out loud</li>
              <li>Only the first letter is capitalised</li>
              <li>Three digits between the words or after both words</li>
              <li>One special character</li>
            </>
          )}
        </ul>
      </main>
    </>
  )
}
