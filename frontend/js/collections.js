const grid = document.querySelector('#collectionsGrid');
const empty = document.querySelector('#collectionsEmpty');
const message = document.querySelector('#collectionsMessage');

async function loadCollections() {
  try {
    const response = await fetch('/api/collections');
    const collections = await response.json();
    if (!response.ok) throw new Error(collections.error || 'Collections could not be loaded.');
    grid.replaceChildren(...collections.map(collection => {
      const card = document.createElement('a');
      card.className = 'collection-archive-card';
      card.href = `/collections/${encodeURIComponent(collection.slug)}`;
      card.setAttribute('aria-label', `Explore ${collection.name}, ${collection.productCount} ${collection.productCount === 1 ? 'piece' : 'pieces'}`);
      const image = document.createElement('img');
      image.className = 'collection-archive-image';
      image.alt = collection.name;
      image.loading = 'lazy';
      if (collection.image) image.src = collection.image;
      else image.hidden = true;
      const shade = document.createElement('span');
      shade.className = 'collection-archive-shade';
      shade.setAttribute('aria-hidden', 'true');
      const content = document.createElement('div');
      content.className = 'collection-archive-copy';
      const count = document.createElement('span');
      count.className = 'collection-archive-count';
      count.textContent = `${collection.productCount} ${collection.productCount === 1 ? 'piece' : 'pieces'}`;
      const title = document.createElement('h2');
      title.textContent = collection.name;
      const description = document.createElement('p');
      description.textContent = collection.description || 'A considered selection from The Assets Gallery.';
      const explore = document.createElement('span');
      explore.className = 'collection-archive-explore';
      explore.append(document.createTextNode('Explore collection '));
      const arrow = document.createElement('span');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '↗';
      explore.append(arrow);
      content.append(count, title, description, explore);
      card.append(image, shade, content);
      return card;
    }));
    empty.hidden = collections.length > 0;
  } catch (error) {
    message.textContent = error.message;
  }
}

loadCollections();
