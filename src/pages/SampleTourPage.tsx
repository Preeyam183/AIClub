import { Link } from 'react-router-dom';
import { ListingTour } from '../components/TourPanel';
import { demoListings } from '../data/demo';
import { tourEnabled } from '../lib/tours';

export function SampleTourPage() {
  const listing = demoListings[0];
  return <div className="page-width interior-page">
    <Link className="back-link" to="/">Back to listings</Link>
    <h1>Explore a sample apartment</h1>
    <p>This model shows how tours work. Its layout and measurements are illustrative.</p>
    <ListingTour listing={listing} demo sampleTour tours={tourEnabled} />
  </div>;
}
