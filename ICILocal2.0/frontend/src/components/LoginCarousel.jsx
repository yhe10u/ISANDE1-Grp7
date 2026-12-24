import { useEffect, useState } from 'react';

const slides = [
  ['campus-friends', 'Between classes', 'Five students talking together on campus'],
  ['baking-class', 'Baking class', 'Two students decorating cupcakes in the training kitchen'],
  ['physical-education', 'Physical education', 'Students practicing a synchronized exercise'],
  ['student-group', 'Campus community', 'Four members of the ICI community posing together'],
  ['study-group', 'Group study', 'Students sharing books on a campus bench'],
  ['computer-lab', 'Computer laboratory', 'Rows of desktop computers and teal chairs in the lab'],
  ['training-kitchen', 'Training kitchen', 'Stainless-steel ovens in the training kitchen'],
  ['library', 'Library', 'Bookshelves and a reading table in the library'],
  ['culinary-students', 'Culinary training', 'Three people posing together, two in culinary uniforms'],
  ['classroom', 'In the classroom', 'Students reading at their desks'],
];

export default function LoginCarousel() {
  const [index, setIndex] = useState(0);
  const [playing] = useState(
    () => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );
  const [hovered, setHovered] = useState(false);
  const [file, caption, description] = slides[index];

  useEffect(() => {
    if (!playing || hovered) return;
    const timer = window.setTimeout(() => {
      setIndex(current => (current + 1) % slides.length);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [index, playing, hovered]);

  return (
    <section
      className="login-carousel"
      aria-label="Campus life"
      aria-roledescription="carousel"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <figure className="login-slide">
        <img
          key={file}
          src={`${import.meta.env.BASE_URL}branding/campus-life/${file}.webp`}
          alt={description}
        />
        <figcaption className="login-slide-caption" aria-live={playing ? 'off' : 'polite'} aria-atomic="true">
          <span>Iligan Computer Institute</span>
          <strong>{caption}</strong>
        </figcaption>
      </figure>
    </section>
  );
}
