
import { Component, Inject, OnDestroy, OnInit, PLATFORM_ID, computed, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService, CaptchaStatus, TokenResponse } from './auth.service';

export type AuthMode = 'login' | 'signup';

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';
const TOKEN_EXPIRES_AT_KEY = 'access_token_expires_at';
const CAPTCHA_SESSION_KEY = 'captcha_session_id';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App implements OnInit, OnDestroy {

  email = '';
  password = '';
  confirmPassword = '';
  captchaAnswer = '';

  readonly mode = signal<AuthMode>('login');
  readonly showPassword = signal(false);
  readonly showConfirmPassword = signal(false);

  readonly captchaId = signal('');
  readonly captchaSessionId = signal('');
  readonly captchaImage = signal('');
  readonly captchaLoading = signal(false);
  readonly captchaAttemptsUsed = signal(0);
  readonly captchaMaxAttempts = signal(4);
  readonly captchaWrongAttempts = signal(0);
  readonly captchaMaxWrongAttempts = signal(3);
  readonly captchaLocked = signal(false);
  readonly captchaRetryAfter = signal(0);

  readonly passwordValue = signal('');
  readonly hasMinLength = computed(() => this.passwordValue().length >= 8);
  readonly hasUppercase = computed(() => /[A-Z]/.test(this.passwordValue()));
  readonly hasLowercase = computed(() => /[a-z]/.test(this.passwordValue()));
  readonly hasNumber = computed(() => /\d/.test(this.passwordValue()));

  readonly message = signal('');
  readonly messageType = signal<'info' | 'success' | 'error'>('info');
  readonly suggestSwitchMode = signal<AuthMode | null>(null);

  readonly isLoading = signal(false);
  readonly isRefreshing = signal(false);
  readonly accessToken = signal('');
  readonly tokenSecondsLeft = signal(0);
  readonly userEmail = signal('');
  readonly successMessage = signal('Successfully logged in');

  readonly isSignup = computed(() => this.mode() === 'signup');
  readonly formattedTokenCountdown = computed(() => {
    const secs = Math.max(0, this.tokenSecondsLeft());
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  });
  readonly captchaAttemptsRemaining = computed(() =>
    this.captchaLocked() ? 0 : Math.max(0, this.captchaMaxAttempts() - this.captchaAttemptsUsed())
  );
  readonly captchaWrongRemaining = computed(() =>
    this.captchaLocked() ? 0 : Math.max(0, this.captchaMaxWrongAttempts() - this.captchaWrongAttempts())
  );

  private readonly isBrowser: boolean;
  private tokenTimerId: ReturnType<typeof setInterval> | null = null;
  private captchaLockTimerId: ReturnType<typeof setInterval> | null = null;
  private autoRefreshTriggered = false;

  constructor(
    private authService: AuthService,
    @Inject(PLATFORM_ID) platformId: object
  ) {
    this.isBrowser = isPlatformBrowser(platformId);
  }

  ngOnInit(): void {
    if (!this.isBrowser) {
      return;
    }

    const savedCaptchaSession = sessionStorage.getItem(CAPTCHA_SESSION_KEY);
    if (savedCaptchaSession) {
      this.captchaSessionId.set(savedCaptchaSession);
    }

    const savedToken = sessionStorage.getItem(ACCESS_TOKEN_KEY);
    const savedRefresh = sessionStorage.getItem(REFRESH_TOKEN_KEY);
    const savedExpiry = Number(sessionStorage.getItem(TOKEN_EXPIRES_AT_KEY) || '0');

    if (savedToken) {
      this.accessToken.set(savedToken);
      if (savedExpiry > Date.now()) {
        this.startTokenCountdown(Math.ceil((savedExpiry - Date.now()) / 1000));
      }
      this.fetchProfile(savedToken, true);
    } else if (savedRefresh) {
      this.refreshSession(true);
    }
  }

  ngOnDestroy(): void {
    this.stopTokenTimer();
    this.stopCaptchaLockTimer();
  }

  setMode(nextMode: AuthMode): void {
    if (this.mode() === nextMode || this.isLoading()) {
      return;
    }

    this.mode.set(nextMode);
    this.password = '';
    this.confirmPassword = '';
    this.passwordValue.set('');
    this.captchaAnswer = '';
    this.showPassword.set(false);
    this.showConfirmPassword.set(false);
    this.clearFeedback();

    if (nextMode === 'signup' && this.isBrowser) {
      this.loadCaptcha();
    }
  }

  onPasswordInput(value: string): void {
    this.password = value;
    this.passwordValue.set(value);
  }

  loadCaptcha(): void {
    if (!this.isBrowser || this.captchaLocked()) {
      return;
    }

    this.captchaLoading.set(true);
    this.captchaAnswer = '';

    this.authService.getCaptcha(this.captchaSessionId() || null).subscribe({
      next: (challenge) => {
        this.captchaId.set(challenge.captcha_id);
        this.setCaptchaSessionId(challenge.captcha_session_id);
        this.captchaImage.set(challenge.image);
        this.applyCaptchaStatus(challenge);
        this.captchaLoading.set(false);
      },
      error: (error: HttpErrorResponse) => {
        console.error('CAPTCHA error:', error);
        this.captchaId.set('');
        this.captchaImage.set('');
        this.captchaLoading.set(false);

        const body = error.error;
        if (body && typeof body === 'object') {
          if (typeof body.captcha_session_id === 'string') {
            this.setCaptchaSessionId(body.captcha_session_id);
          }
          this.applyCaptchaStatus(body);
          if (body.locked) {
            this.clearSensitiveFormData();
          }
        }

        this.setFeedback(
          'error',
          this.extractErrorMessage(error, 'Failed to load CAPTCHA. Click Refresh to try again.')
        );
      }
    });
  }

  togglePasswordVisibility(): void {
    this.showPassword.update((visible) => !visible);
  }

  toggleConfirmPasswordVisibility(): void {
    this.showConfirmPassword.update((visible) => !visible);
  }

  onSubmit(event: Event): void {
    event.preventDefault();

    if (this.isLoading()) {
      return;
    }

    this.clearFeedback();

    if (this.isSignup() && this.captchaLocked()) {
      this.setFeedback(
        'error',
        `CAPTCHA is locked for ${this.captchaRetryAfter()}s after repeated failed attempts.`
      );
      return;
    }

    const trimmedEmail = this.email.trim().toLowerCase();
    this.email = trimmedEmail;

    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      this.setFeedback('error', 'Please enter a valid email address.');
      return;
    }

    if (!this.password) {
      this.setFeedback('error', 'Please enter your password.');
      return;
    }

    if (this.isSignup()) {
      if (!this.hasMinLength() || !this.hasUppercase() || !this.hasLowercase() || !this.hasNumber()) {
        this.setFeedback(
          'error',
          'Password must be at least 8 characters and include uppercase, lowercase, and a number.'
        );
        return;
      }

      if (this.password !== this.confirmPassword) {
        this.setFeedback('error', 'Passwords do not match.');
        return;
      }

      const trimmedCaptcha = this.captchaAnswer.trim();
      if (!this.captchaId() || !trimmedCaptcha) {
        this.setFeedback('error', 'Please complete the CAPTCHA verification.');
        return;
      }

      this.register(trimmedEmail, this.password, this.captchaId(), trimmedCaptcha);
    } else {
      this.login(trimmedEmail, this.password);
    }
  }

  login(email: string, password: string): void {
    this.isLoading.set(true);
    this.setFeedback('info', 'Signing you in...');

    this.authService.login({ email, password }).subscribe({
      next: (response) => {
        this.saveTokens(response);
        this.password = '';
        this.confirmPassword = '';
        this.setFeedback('success', 'Signed in! Loading your profile...');
        this.fetchProfile(response.access_token, true);
      },
      error: (error: HttpErrorResponse) => {
        console.error('Login error:', error);
        this.isLoading.set(false);

        if (error.status === 401) {
          this.setFeedback(
            'error',
            'Invalid email or password. Check for typos or create a new account.',
            'signup'
          );
          return;
        }

        this.setFeedback(
          'error',
          this.extractErrorMessage(error, 'Login failed. Please try again.')
        );
      }
    });
  }

  register(email: string, password: string, captchaId: string, captchaAnswer: string): void {
    this.isLoading.set(true);
    this.setFeedback('info', 'Creating your account...');

    this.authService.register({
      email,
      password,
      captcha_id: captchaId,
      captcha_answer: captchaAnswer,
      captcha_session_id: this.captchaSessionId() || null
    }).subscribe({
      next: (response) => {
        this.password = '';
        this.confirmPassword = '';
        this.passwordValue.set('');
        this.captchaAnswer = '';
        this.resetCaptchaCounters();

        if (response.access_token) {
          this.saveTokens(response);
          this.setFeedback('success', 'Account created! Loading your profile...');
          this.fetchProfile(response.access_token, true);
          return;
        }

        this.isLoading.set(false);
        this.mode.set('login');
        this.setFeedback(
          'success',
          `Account created for ${response.email}. You can sign in now.`
        );
      },
      error: (error: HttpErrorResponse) => {
        console.error('Registration error:', error);
        this.isLoading.set(false);

        const body = error.error;
        if (body && typeof body === 'object') {
          if (typeof body.captcha_session_id === 'string') {
            this.setCaptchaSessionId(body.captcha_session_id);
          }
          this.applyCaptchaStatus(body);

          if (body.data_cleared || body.locked) {
            this.clearSensitiveFormData();
            this.setFeedback(
              'error',
              this.extractErrorMessage(
                error,
                'Too many failed CAPTCHA attempts. Your info was cleared and a security alert was logged.'
              )
            );
            return;
          }
        }

        this.loadCaptcha();

        if (error.status === 400) {
          const msg = this.extractErrorMessage(error, 'Sign up failed.');
          const isDuplicate = msg.toLowerCase().includes('already registered');
          this.setFeedback(
            'error',
            isDuplicate ? `${msg}. Try signing in instead.` : msg,
            isDuplicate ? 'login' : null
          );
          return;
        }

        this.setFeedback(
          'error',
          this.extractErrorMessage(error, 'Sign up failed. Please try again.')
        );
      }
    });
  }

  refreshSession(silent = false): void {
    if (this.isRefreshing()) {
      return;
    }

    const storedRefresh = this.isBrowser ? sessionStorage.getItem(REFRESH_TOKEN_KEY) : null;
    this.isRefreshing.set(true);
    if (!silent) {
      this.setFeedback('info', 'Rotating refresh token & issuing new access token...');
    }

    this.authService.refreshTokens(storedRefresh).subscribe({
      next: (tokens) => {
        this.isRefreshing.set(false);
        this.saveTokens(tokens);
        if (!silent) {
          this.setFeedback('success', 'Session refreshed with a new short-lived access token.');
        }
        if (!this.userEmail()) {
          this.fetchProfile(tokens.access_token, false);
        }
      },
      error: (error: HttpErrorResponse) => {
        console.error('Refresh token error:', error);
        this.isRefreshing.set(false);
        this.clearAuthState();
        this.setFeedback(
          'error',
          this.extractErrorMessage(error, 'Your session expired. Please sign in again.')
        );
      }
    });
  }

  logout(): void {
    const storedRefresh = this.isBrowser ? sessionStorage.getItem(REFRESH_TOKEN_KEY) : null;

    this.authService.logout(storedRefresh).subscribe({
      next: () => {
        this.finishLogout('You have been signed out and your refresh token was revoked.');
      },
      error: () => {
        this.finishLogout('You have been signed out.');
      }
    });
  }

  private finishLogout(msg: string): void {
    this.clearAuthState();
    this.clearSensitiveFormData();
    this.showPassword.set(false);
    this.showConfirmPassword.set(false);
    this.mode.set('login');
    this.setFeedback('info', msg);
  }

  private saveTokens(tokens: TokenResponse): void {
    this.accessToken.set(tokens.access_token);
    this.autoRefreshTriggered = false;

    const ttlSeconds = Math.max(10, tokens.expires_in || 300);
    const expiresAt = Date.now() + ttlSeconds * 1000;

    if (this.isBrowser) {
      sessionStorage.setItem(ACCESS_TOKEN_KEY, tokens.access_token);
      sessionStorage.setItem(TOKEN_EXPIRES_AT_KEY, String(expiresAt));
      if (tokens.refresh_token) {
        sessionStorage.setItem(REFRESH_TOKEN_KEY, tokens.refresh_token);
      }
    }

    this.startTokenCountdown(ttlSeconds);
  }

  private clearAuthState(): void {
    this.stopTokenTimer();
    this.accessToken.set('');
    this.tokenSecondsLeft.set(0);
    this.userEmail.set('');
    this.isLoading.set(false);
    this.autoRefreshTriggered = false;

    if (this.isBrowser) {
      sessionStorage.removeItem(ACCESS_TOKEN_KEY);
      sessionStorage.removeItem(REFRESH_TOKEN_KEY);
      sessionStorage.removeItem(TOKEN_EXPIRES_AT_KEY);
    }
  }

  private clearSensitiveFormData(): void {
    this.email = '';
    this.password = '';
    this.confirmPassword = '';
    this.passwordValue.set('');
    this.captchaAnswer = '';
    this.captchaId.set('');
    this.captchaImage.set('');
  }

  private setCaptchaSessionId(id: string): void {
    if (!id) {
      return;
    }
    this.captchaSessionId.set(id);
    if (this.isBrowser) {
      sessionStorage.setItem(CAPTCHA_SESSION_KEY, id);
    }
  }

  private resetCaptchaCounters(): void {
    this.stopCaptchaLockTimer();
    this.captchaAttemptsUsed.set(0);
    this.captchaWrongAttempts.set(0);
    this.captchaLocked.set(false);
    this.captchaRetryAfter.set(0);
    if (this.isBrowser) {
      sessionStorage.removeItem(CAPTCHA_SESSION_KEY);
    }
    this.captchaSessionId.set('');
  }

  private applyCaptchaStatus(status: Partial<CaptchaStatus>): void {
    if (typeof status.attempts_used === 'number') {
      this.captchaAttemptsUsed.set(status.attempts_used);
    }
    if (typeof status.max_attempts === 'number') {
      this.captchaMaxAttempts.set(status.max_attempts);
    }
    if (typeof status.wrong_attempts === 'number') {
      this.captchaWrongAttempts.set(status.wrong_attempts);
    }
    if (typeof status.max_wrong_attempts === 'number') {
      this.captchaMaxWrongAttempts.set(status.max_wrong_attempts);
    }
    if (status.locked) {
      const waitSeconds = Math.max(1, Number(status.retry_after || 60));
      this.startCaptchaLockCountdown(waitSeconds);
    } else if (status.locked === false) {
      this.stopCaptchaLockTimer();
      this.captchaLocked.set(false);
      this.captchaRetryAfter.set(0);
    }
  }

  private startCaptchaLockCountdown(seconds: number): void {
    this.stopCaptchaLockTimer();
    this.captchaLocked.set(true);
    this.captchaRetryAfter.set(seconds);

    if (!this.isBrowser) {
      return;
    }

    this.captchaLockTimerId = setInterval(() => {
      const next = this.captchaRetryAfter() - 1;
      if (next <= 0) {
        this.stopCaptchaLockTimer();
        this.captchaLocked.set(false);
        this.captchaRetryAfter.set(0);
        if (this.isSignup()) {
          this.loadCaptcha();
        }
      } else {
        this.captchaRetryAfter.set(next);
      }
    }, 1000);
  }

  private stopCaptchaLockTimer(): void {
    if (this.captchaLockTimerId !== null) {
      clearInterval(this.captchaLockTimerId);
      this.captchaLockTimerId = null;
    }
  }

  private startTokenCountdown(seconds: number): void {
    this.stopTokenTimer();
    this.tokenSecondsLeft.set(Math.max(0, seconds));

    if (!this.isBrowser) {
      return;
    }

    this.tokenTimerId = setInterval(() => {
      const expiry = Number(sessionStorage.getItem(TOKEN_EXPIRES_AT_KEY) || '0');
      const remaining = Math.max(0, Math.ceil((expiry - Date.now()) / 1000));
      this.tokenSecondsLeft.set(remaining);

      if (remaining <= 30 && this.userEmail() && !this.autoRefreshTriggered && !this.isRefreshing()) {
        this.autoRefreshTriggered = true;
        this.refreshSession(true);
      }
    }, 1000);
  }

  private stopTokenTimer(): void {
    if (this.tokenTimerId !== null) {
      clearInterval(this.tokenTimerId);
      this.tokenTimerId = null;
    }
  }

  private setFeedback(
    type: 'info' | 'success' | 'error',
    text: string,
    switchSuggestion: AuthMode | null = null
  ): void {
    this.messageType.set(type);
    this.message.set(text);
    this.suggestSwitchMode.set(switchSuggestion);
  }

  private clearFeedback(): void {
    this.message.set('');
    this.messageType.set('info');
    this.suggestSwitchMode.set(null);
  }

  private fetchProfile(token: string, allowRefreshRetry: boolean): void {
    this.authService.getProfile(token).subscribe({
      next: (profile) => {
        this.isLoading.set(false);
        this.userEmail.set(profile.email);
        this.successMessage.set(profile.message || 'Successfully logged in');
        this.clearFeedback();
      },
      error: (error: HttpErrorResponse) => {
        console.error('Profile error:', error);

        if (error.status === 401 && allowRefreshRetry) {
          const storedRefresh = this.isBrowser ? sessionStorage.getItem(REFRESH_TOKEN_KEY) : null;
          this.authService.refreshTokens(storedRefresh).subscribe({
            next: (tokens) => {
              this.saveTokens(tokens);
              this.fetchProfile(tokens.access_token, false);
            },
            error: () => {
              this.clearAuthState();
              this.setFeedback('error', 'Your session expired. Please sign in again.');
            }
          });
          return;
        }

        this.isLoading.set(false);

        if (error.status === 401 || error.status === 404) {
          this.clearAuthState();
          this.setFeedback('error', 'Your session expired. Please sign in again.');
          return;
        }

        this.setFeedback(
          'error',
          this.extractErrorMessage(error, 'Failed to load profile.')
        );
      }
    });
  }

  private extractErrorMessage(error: HttpErrorResponse, fallback: string): string {
    if (error.status === 0) {
      return `Cannot connect to backend at ${this.authService.apiUrl}. Make sure the FastAPI server is running.`;
    }

    const detail = error.error?.detail;
    if (typeof detail === 'string' && detail.length > 0) {
      return detail;
    }

    if (Array.isArray(detail) && detail.length > 0) {
      const firstMessage = detail[0]?.msg;
      if (typeof firstMessage === 'string' && firstMessage.length > 0) {
        return firstMessage.replace(/^Value error,\s*/i, '');
      }
    }

    return fallback;
  }
}
