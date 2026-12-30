import { useEffect, useState } from "react"
import { endpoint, type } from "tagfetch"
import { useMutation, useQuery } from "tagfetch/react"

const getPhoto = endpoint("GET", "/photos/:id", {
  parse: "blob",
  tags: ({ path }) => ["photo", path.id],
})

const savePhoto = endpoint("PUT", "/photos/:id", {
  body: type<File>(),
  invalidates: ({ path }) => [["photo", path.id]],
})

export function Photo({ id }: { id: number }) {
  const photo = useQuery(getPhoto, { path: { id } })
  const save = useMutation(savePhoto)
  const [address, setAddress] = useState<string>()

  useEffect(() => {
    if (!photo.data) return
    const url = URL.createObjectURL(photo.data)
    setAddress(url)
    return () => URL.revokeObjectURL(url) // frees the memory
  }, [photo.data])

  if (photo.isLoading) return <p>Loading</p>
  if (photo.error) return <p>{photo.error.message}</p>

  return (
    <>
      <img src={address} alt="" />
      <input
        type="file"
        aria-label="New photo"
        disabled={save.isPending}
        onClick={({ currentTarget }) => (currentTarget.value = "")} // so that the same file can be tried again
        onChange={({ target }) => target.files?.[0] && save.mutate({ path: { id }, body: target.files[0] })}
      />
      {save.error && <p>{save.error.message}</p>}
    </>
  )
}
