import { logoUrl, taglineLogoUrl } from '../branding.js';
import './brand-logo.css';

/**
 * The ICI logo followed by the product name. The manual does not allow anything to be added to the logo, so
 * "Local 2.0" is ordinary text outside the logo's clear space. `tagline` shows the full logo and stacks the name below it.
 */
export function BrandLogo({ tagline = false, product = tagline ? 'ICI Local 2.0' : 'Local 2.0' }) {
  return <span className={`brand-logo${tagline ? ' brand-logo-stacked' : ''}`} role="img" aria-label="ICI Local 2.0">
    <img src={tagline ? taglineLogoUrl : logoUrl} alt="" />
    {product && <span className="brand-logo-product" aria-hidden="true">{product}</span>}
  </span>;
}
