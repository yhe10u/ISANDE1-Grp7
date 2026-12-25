import { logoUrl, taglineLogoUrl } from '../branding.js';
import './brand-logo.css';

/**
 * The official ICI logo, for screens outside the signed-in app. `tagline` shows the full logo with the product name below it,
 * as ordinary text outside the logo's clear space, because the manual does not allow anything to be added to the logo.
 */
export function BrandLogo({ tagline = false }) {
  return <span className={`brand-logo${tagline ? ' brand-logo-stacked' : ''}`} role="img" aria-label="ICI Local 2.0">
    <img src={tagline ? taglineLogoUrl : logoUrl} alt="" />
    {tagline && <span className="brand-logo-product" aria-hidden="true">ICI Local 2.0</span>}
  </span>;
}
