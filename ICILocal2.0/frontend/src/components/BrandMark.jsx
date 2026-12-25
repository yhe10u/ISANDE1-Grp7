import { BrandLogo } from './BrandLogo.jsx';
import './status-pages.css';

/** Full ICI logo and product name, used on the signed-out screens (ICI2-105). */
export function BrandMark() {
  return <div className="auth-brand"><BrandLogo tagline /></div>;
}
