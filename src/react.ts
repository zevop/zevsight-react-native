import { Component, createElement, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { captureException, setRoute } from './client';

export interface FallbackProps {
  error: unknown;
  /** Renders the children again. */
  reset: () => void;
}

export interface ErrorBoundaryProps {
  children?: ReactNode;
  /** What to show instead of the part that crashed. */
  fallback?: ReactNode | ((props: FallbackProps) => ReactNode);
  /** Called after the error is reported. */
  onError?: (error: unknown, info: ErrorInfo) => void;
  /** Attributes for errors caught here ("area": "checkout"). */
  attrs?: Record<string, string>;
}

interface BoundaryState {
  error: unknown;
  failed: boolean;
}

/**
 * Catches render errors below it, reports them as crashes with the
 * component stack, and shows the fallback. Without a fallback it renders
 * nothing where the children were.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    captureException(error, {
      handled: false,
      mechanism: 'react.errorboundary',
      attrs: this.props.attrs,
      contexts: info.componentStack ? { react: { component_stack: info.componentStack.trim().slice(0, 4000) } } : undefined,
    });
    try {
      this.props.onError?.(error, info);
    } catch {
      /* the app's handler must not break the boundary */
    }
  }

  reset = (): void => this.setState({ error: null, failed: false });

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const f = this.props.fallback;
    return typeof f === 'function' ? f({ error: this.state.error, reset: this.reset }) : createElement(Fragment, null, f ?? null);
  }
}

/**
 * Names the screen on display for errors and logs, and leaves a
 * navigation breadcrumb when it changes. With Expo Router, in the root
 * layout: useZevSightRoute(usePathname()). With React Navigation: the
 * current route's name.
 */
export function useZevSightRoute(route: string | null | undefined): void {
  // Set during render, not in an effect: a child that crashes on its
  // first render must already carry the route. Setting it is idempotent.
  setRoute(route ?? null);
}
