-- INDB bracket qualifiers ("White sauce (medium)", "Bread (toasted)", "Pasta (with cream)") were
-- seeded as standalone food names, so a bare "medium" matched White sauce. scripts/seed.ts no longer
-- does this (it adds "white sauce medium" as a variant instead); this removes the rows already seeded.
-- Mirrors isQualifierBracket() in scripts/seed.ts. Only touches INDB 'hindi' names; idempotent.
delete from food_names fn
using foods f
where f.id = fn.food_id
  and f.source_type = 'database_indb'
  and fn.kind = 'hindi'
  and (
    fn.normalized like 'with %'
    or fn.normalized ~ '^(small|medium|large|big|thick|thin|plain|sweet|sweetened|unsweetened|salted|unsalted|salty|spicy|mild|dry|wet|toasted|steamed|stirred|baked|grilled|fried|roasted|boiled|raw|cooked|vegetarian|veg|non|indian|english|style|curry|homemade|home|made|instant|hot|cold|with|without|and|or)( (small|medium|large|big|thick|thin|plain|sweet|sweetened|unsweetened|salted|unsalted|salty|spicy|mild|dry|wet|toasted|steamed|stirred|baked|grilled|fried|roasted|boiled|raw|cooked|vegetarian|veg|non|indian|english|style|curry|homemade|home|made|instant|hot|cold|with|without|and|or))*$'
  );
