import { logoUrl } from '../branding.js';
import './status-pages.css';

/** ICI logo and product name, used on the signed-out screens (ICI2-105). */
export function BrandMark() {
  return <div className="auth-brand">
    <img className="auth-logo" src={logoUrl} alt="ICI Local 2.0" />
  </div>;
}
