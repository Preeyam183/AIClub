import { Link } from 'react-router-dom';
import { ListingTour } from '../components/TourPanel';
import { demoListings } from '../data/demo';
import { tourEnabled } from '../lib/tours';
import { PanoSection } from '../components/PanoSection';

export function SampleTourPage() {
  const listing = demoListings[0];
  return <div className="page-width interior-page">
    <Link className="back-link" to="/">Back to listings</Link>
    <h1>Explore a sample apartment</h1>
    <p>Look around each room in 360°, then explore the 3D model. The layout and measurements are illustrative.</p>
    <PanoSection tourId={listing.id} />
    <ListingTour listing={listing} demo sampleTour tours={tourEnabled} />
  </div>;
}
