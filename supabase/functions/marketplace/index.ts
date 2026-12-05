import { HttpError, json, readObject, requireUser, serve, uuid } from '../_shared/http.ts';

const editable = [
  'title', 'description', 'address', 'city', 'state', 'neighborhood', 'price', 'beds', 'baths', 'sqft',
  'listing_type', 'available_from', 'available_to', 'amenities', 'images', 'host_name', 'status',
];

serve(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const { user, client } = await requireUser(req);
  const { action, id, listing, status, message, saved } = await readObject(req);
  if (!uuid(id)) throw new HttpError(400, 'invalid_listing_id');

  if (action === 'save') {
    if (typeof saved !== 'boolean') throw new HttpError(400, 'invalid_request');
    const { error } = saved
      ? await client.from('rentcheck_favorites').upsert({ user_id: user.id, listing_id: id }, {
        onConflict: 'user_id,listing_id', ignoreDuplicates: true,
      })
      : await client.from('rentcheck_favorites').delete().eq('user_id', user.id).eq('listing_id', id);
    if (error) throw new HttpError(409, 'favorite_unavailable');
    return json(null, 204);
  }

  if (action === 'inquiry') {
    if (typeof message !== 'string' || message.trim().length < 10 || message.trim().length > 2000 || !user.email) {
      throw new HttpError(400, 'invalid_inquiry');
    }
    const { data, error } = await client.from('rentcheck_inquiries').insert({
      listing_id: id, sender_id: user.id, sender_email: user.email, message: message.trim(),
    }).select().single();
    if (error) throw new HttpError(409, 'inquiry_unavailable');
    return json(data);
  }

  if (action === 'create' || action === 'update') {
    if (!listing || typeof listing !== 'object' || Array.isArray(listing)) throw new HttpError(400, 'invalid_listing');
    const values = Object.fromEntries(Object.entries(listing).filter(([name]) => editable.includes(name)));
    const { data, error } = action === 'create'
      ? await client.from('rentcheck_listings').insert({ ...values, id, owner_id: user.id }).select().single()
      : await client.from('rentcheck_listings').update(values).eq('id', id).eq('owner_id', user.id).select().single();
    if (error) throw new HttpError(409, 'listing_could_not_be_saved');
    return json(data);
  }

  if (action === 'status' || action === 'delete') {
    if (action === 'status' && status !== 'published' && status !== 'rented') throw new HttpError(400, 'invalid_status');
    const listings = client.from('rentcheck_listings');
    const query = action === 'delete' ? listings.delete() : listings.update({ status });
    const { data, error } = await query.eq('id', id).eq('owner_id', user.id).select('id').maybeSingle();
    if (error) throw new HttpError(409, 'listing_could_not_be_changed');
    if (!data) throw new HttpError(404, 'listing_not_found');
    return json(null, 204);
  }

  throw new HttpError(400, 'invalid_action');
});
