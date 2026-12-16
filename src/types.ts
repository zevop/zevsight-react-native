/** A stack frame, innermost first (the engine's order). */
export interface Frame {
  function?: string;
  file?: string;
  line?: number;
  column?: number;
  /** Native frames: the library or executable (libhermes.so); Java frames: the class. */
  module?: string;
  /** Native frames: the address, "0x1a2b3c". */
  instruction_addr?: string;
  in_app?: boolean;
}

export interface Exception {
  type: string;
  value?: string;
  frames?: Frame[];
}

export interface Breadcrumb {
  ts: string;
  /** navigation, http, app, console, log or your own. */
  category: string;
  level?: 'debug' | 'info' | 'warning' | 'error';
  message?: string;
  data?: Record<string, string>;
}

/** Who saw it: your own id for the user (not an email or a name). */
export interface User {
  id: string;
}

/** The body of an error event (engine ADR 0010). */
export interface ErrorBody {
  exceptions?: Exception[];
  message?: string;
  handled?: boolean;
  mechanism?: string;
  platform?: string;
  release?: string;
  dist?: string;
  user?: User;
  session_id?: string;
  fingerprint?: string[];
  breadcrumbs?: Breadcrumb[];
  contexts?: Record<string, Record<string, string>>;
}

/** One event as sent to /v1/ingest/client. */
export interface ZevSightEvent {
  type: 'error' | 'log';
  service: string;
  environment: string;
  ts: string;
  severity?: string;
  attrs?: Record<string, string>;
  body: ErrorBody | { message: string; [k: string]: unknown };
}

export interface Options {
  /** The client key (zsc_…). Public: it ships inside the app. */
  key: string;
  /** The service this app is, as in ZevSight (lower case, digits, . _ -). */
  service: string;
  /** Default: production. */
  environment?: string;
  /**
   * The version running. Default with expo-application: "<version>+<build>"
   * (1.4.2+87). Must match the release source maps are uploaded for.
   */
  release?: string;
  /** Tells builds of one release apart. Default: the platform, "ios" or "android". */
  dist?: string;
  /**
   * The app's bundle or package id, sent so a key limited to app ids
   * accepts it. Default with expo-application: its applicationId.
   */
  appId?: string;
  /** Default: https://ingest.zevsight.com */
  endpoint?: string;
  /** Share of errors sent, 0 to 1. Default 1. */
  sampleRate?: number;
  /** Change or drop (return null) an event before it is sent. */
  beforeSend?: (event: ZevSightEvent) => ZevSightEvent | null;
  /** Errors whose message matches are not sent. */
  ignoreErrors?: Array<string | RegExp>;
  /** Which files are your code. Default: the app's JS bundle. */
  inApp?: (file: string) => boolean;
  /** Breadcrumbs kept for the next error. Default 50, at most 100. */
  maxBreadcrumbs?: number;
  /** Automatic breadcrumbs, each on by default. */
  breadcrumbs?: { console?: boolean; http?: boolean; appState?: boolean };
  /** Most errors sent per minute. Default 30. */
  maxErrorsPerMinute?: number;
  /**
   * Where unsent events wait (offline, or a crash before they went). Default:
   * @react-native-async-storage/async-storage when installed, else memory.
   */
  storage?: Storage | null;
  /** false: capture nothing (for example in development). */
  enabled?: boolean;
}

/** A key-value store, like AsyncStorage. */
export interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export type Level = 'debug' | 'info' | 'warn' | 'error';
