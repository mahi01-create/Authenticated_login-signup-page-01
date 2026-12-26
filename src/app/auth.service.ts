
import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable, finalize, shareReplay } from 'rxjs';

export interface AuthCredentials {
  email: string;
  password: string;
}

export interface RegisterRequest extends AuthCredentials {
  captcha_id: string;
  captcha_answer: string;
  captcha_session_id?: string | null;
}

export interface CaptchaStatus {
  locked: boolean;
  retry_after: number;
  attempts_used: number;
  attempts_remaining: number;
  wrong_attempts: number;
  wrong_attempts_remaining: number;
  max_attempts: number;
  max_wrong_attempts: number;
}

export interface CaptchaResponse extends CaptchaStatus {
  captcha_id: string;
  captcha_session_id: string;
  image: string;
  expires_in: number;
}

export interface TokenResponse {
  message: string;
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in: number;
}

export interface RegisterResponse extends TokenResponse {
  email: string;
}

export interface ProfileResponse {
  message: string;
  email: string;
  access_token_ttl_seconds?: number;
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {

  readonly apiUrl = 'http://127.0.0.1:8000';
  private refreshInFlight$: Observable<TokenResponse> | null = null;

  constructor(private http: HttpClient) {}

  // CAPTCHA API
  getCaptcha(sessionId?: string | null): Observable<CaptchaResponse> {
    let params = new HttpParams();
    if (sessionId) {
      params = params.set('session_id', sessionId);
    }
    return this.http.get<CaptchaResponse>(`${this.apiUrl}/captcha`, {
      params,
      withCredentials: true
    });
  }

  // Login API
  login(data: AuthCredentials): Observable<TokenResponse> {
    return this.http.post<TokenResponse>(`${this.apiUrl}/login`, data, {
      withCredentials: true
    });
  }

  // Registration API
  register(data: RegisterRequest): Observable<RegisterResponse> {
    return this.http.post<RegisterResponse>(`${this.apiUrl}/register`, data, {
      withCredentials: true
    });
  }

  // Refresh short-lived access token using rotating refresh token (single-flight)
  refreshTokens(refreshToken?: string | null): Observable<TokenResponse> {
    if (this.refreshInFlight$) {
      return this.refreshInFlight$;
    }

    const body = refreshToken ? { refresh_token: refreshToken } : {};
    this.refreshInFlight$ = this.http
      .post<TokenResponse>(`${this.apiUrl}/refresh`, body, {
        withCredentials: true
      })
      .pipe(
        finalize(() => {
          this.refreshInFlight$ = null;
        }),
        shareReplay({ bufferSize: 1, refCount: false })
      );

    return this.refreshInFlight$;
  }

  // Logout API (revokes refresh token family server-side)
  logout(refreshToken?: string | null): Observable<{ message: string }> {
    const body = refreshToken ? { refresh_token: refreshToken } : {};
    return this.http.post<{ message: string }>(`${this.apiUrl}/logout`, body, {
      withCredentials: true
    });
  }

  // Protected profile API
  getProfile(token: string): Observable<ProfileResponse> {
    return this.http.get<ProfileResponse>(`${this.apiUrl}/profile`, {
      headers: new HttpHeaders({
        Authorization: `Bearer ${token}`
      }),
      withCredentials: true
    });
  }
}
