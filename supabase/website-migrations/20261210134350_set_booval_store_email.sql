update public.stores
set email = 'techm8.booval@gmail.com', updated_at = now()
where slug = 'booval' and email is distinct from 'techm8.booval@gmail.com';
