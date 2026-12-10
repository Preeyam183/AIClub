import { Link, useSearchParams } from 'react-router-dom';
import { ListingTour, TourPreview } from '../components/TourPanel';
import { demoListings, scanDemos } from '../data/demo';
import { demoTourFor, tourEnabled } from '../lib/tours';
import { PanoSection } from '../components/PanoSection';

export function SampleTourPage() {
  const [params] = useSearchParams();
  const scan = scanDemos.find(item => item.id === params.get('scan'));
  const listing = demoListings[0];
  return <div className="page-width interior-page">
    <Link className="back-link" to="/">Back to listings</Link>
    <h1>{scan?.title ?? 'Explore a sample apartment'}</h1>
    <nav className="tour-actions" aria-label="Sample tours">
      <Link className="button outline" to="/sample-tour">Sample apartment</Link>
      <Link className="button outline" to="/sample-tour?scan=sci-lounge">RentCheck SC&amp;I scan</Link>
      <Link className="button outline" to="/sample-tour?scan=sci-lounge-polycam">Polycam comparison</Link>
    </nav>
    {scan ? <>
      <p className="description-text">{scan.description}</p>
      {tourEnabled && <TourPreview key={scan.id} asset={demoTourFor(scan.id)} />}
    </> : <>
      <p>Look around each room in 360°, then explore the 3D model. The layout and measurements are illustrative.</p>
      <PanoSection tourId={listing.id} />
      <ListingTour listing={listing} demo sampleTour tours={tourEnabled} />
    </>}
  </div>;
}
