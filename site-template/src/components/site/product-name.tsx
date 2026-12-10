import { displayProductName } from "@/lib/product-name";

/** Nom de produit affiché proprement ; la référence reste dans le titre (lue par les lecteurs d'écran). */
export function ProductName({ name, priceShown, refClassName }: { name: string; priceShown: boolean; refClassName: string }) {
  const { title, ref } = displayProductName(name, { priceShown });
  return (
    <>
      {title}
      {ref && (
        <span className={`whitespace-nowrap text-sm font-normal ${refClassName}`}>
          {" "}
          <span aria-hidden>·</span> réf. {ref}
        </span>
      )}
    </>
  );
}
